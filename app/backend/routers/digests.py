"""Weekly Update, Digest history, channel drill-down and watch-item triage."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict

from backend.core import lakebase
from backend.core.config import get_settings
from backend.core.errors import Forbidden
from backend.core.identity import Viewer, viewer
from backend.core.reader import read
from backend.data import snapshot
from backend.domain import notify, redact, store, watch
from backend.domain.publish import load_config

router = APIRouter(prefix="/api")


def _list_item(r: dict, v: Viewer) -> dict:
    mini = {"summary": r["summary"], "sections": {"top": {}, "bottom": {}, "zero_negative": [], "contracts": [],
                                                   "compliance": []}, "wow": r.get("wow") or {}}
    red = redact.digest_for(mini, v)
    w = r.get("wow") or {}
    regions = v.regions
    cnt = lambda k: sum(1 for m in w.get(k, []) if m.get("region") in regions)  # noqa: E731
    return {"digest_id": r["digest_id"], "run_id": r.get("run_id"), "iso_week": r["iso_week"], "week_label": r["week_label"],
            "as_of_week_end": r["as_of_week_end"], "trigger": r["trigger"], "requested_by": r.get("requested_by"),
            "published_at": r["published_at"], "is_current": r["is_current"], "summary": red["summary"],
            "wow_headline": red["wow"].get("headline", []), "top_entered": cnt("top_entered"), "top_exited": cnt("top_exited"),
            "new_watch": cnt("new_watch"), "resolved_watch": cnt("resolved_watch")}


@router.get("/digests/current")
def current_digest(v: Viewer = Depends(viewer)) -> dict:
    return read("digest.current",
                ("lakebase", lambda: redact.digest_for(_require(store.digest_lakebase(None)), v)),
                ("warehouse", lambda: redact.digest_for(store.digest_from_gold(), v)),
                synthetic=lambda: redact.digest_for(snapshot.get("current_digest"), v))


def _require(d):
    if d is None:
        raise LookupError("no digest published yet")
    return d


@router.get("/digests")
def list_digests(v: Viewer = Depends(viewer)) -> dict:
    return read("digest.list",
                ("lakebase", lambda: [_list_item(r, v) for r in store.digest_list_lakebase()]),
                synthetic=lambda: [_list_item(r, v) for r in snapshot.get("digest_list", [])], empty=[])


@router.get("/digests/{digest_id}")
def get_digest(digest_id: str, v: Viewer = Depends(viewer)) -> dict:
    def snap():
        for d in [snapshot.get("current_digest")] + list(snapshot.get("digests", []) or []):
            if d and d.get("digest_id") == digest_id:
                return redact.digest_for(d, v)
        return None
    return read("digest.get", ("lakebase", lambda: redact.digest_for(_require(store.digest_lakebase(digest_id)), v)),
                synthetic=snap)


# ───────────────────────────── channel drill-down

def _channel_for_view(d: dict | None, v: Viewer, items: list[dict]) -> dict | None:
    if d is None:
        return None
    if d["channel"]["region"] not in v.regions:
        raise PermissionError(f"channel is in {d['channel']['region']}, outside your view")
    if not v.see_compliance:
        d["compliance"] = [{**c, "case_type": None, "summary": None, "redacted": True} for c in d["compliance"]]
    d["watch_items"] = items
    return d


def _watch_for_channel(gid: str, v: Viewer) -> list[dict]:
    try:
        _, rules, _ = load_config()
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.watch_item WHERE golden_channel_id = %s ORDER BY last_seen_at DESC", (gid,))
        now = dt.datetime.now(dt.timezone.utc)
        return [watch.item_view(r, rules, now, v.see_compliance, v.may_act(r)) for r in rows]
    except Exception:  # noqa: BLE001
        return []


@router.get("/channels/{gid}")
def channel(gid: str, v: Viewer = Depends(viewer)) -> dict:
    def live():
        return _channel_for_view(store.channel_detail_warehouse(gid), v, _watch_for_channel(gid, v))

    def snap():
        d = (snapshot.get("channels", {}) or {}).get(gid)
        return _channel_for_view(dict(d), v, []) if d else None

    env = read("channel", ("warehouse", live), synthetic=snap)
    return env


# ───────────────────────────── watch items

@router.get("/watch-items")
def watch_items(status: str | None = None, section: str | None = None, v: Viewer = Depends(viewer)) -> dict:
    def live():
        _, rules, _ = load_config()
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.watch_item ORDER BY last_seen_at DESC, severity")
        now = dt.datetime.now(dt.timezone.utc)
        out = [watch.item_view(r, rules, now, v.see_compliance, v.may_act(r)) for r in rows if r["region"] in v.regions]
        if status:
            out = [i for i in out if i["status"] == status.upper()]
        if section:
            out = [i for i in out if i["section"] == section.upper()]
        return out
    return read("watch.list", ("lakebase", live), synthetic=lambda: snapshot.get("watch_items", []), empty=[])


@router.get("/watch-items/{item_id}/events")
def watch_events(item_id: str, v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            item = lakebase.fetch_all(conn, f"SELECT region, section, restricted FROM {s}.watch_item WHERE item_id = %s", (item_id,))
            if not item or item[0]["region"] not in v.regions:
                return []
            rows = lakebase.fetch_all(conn, f"SELECT event_id, item_id, at, actor, event_type, from_status, to_status, reason, "
                                            f"source FROM {s}.watch_item_event WHERE item_id = %s ORDER BY at DESC", (item_id,))
        hide = item[0]["restricted"] and not v.see_compliance
        return [{**store.row_iso(r), "reason": redact.text_for(r["reason"], v) if hide else r["reason"]} for r in rows]
    return read("watch.events", ("lakebase", live), empty=[])


class WatchActionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: str
    reason: str | None = None
    owner: str | None = None
    expected_status: str | None = None


def apply_watch_action(item_id: str, body: WatchActionIn, v: Viewer, source: str = "app") -> dict:
    from backend.domain.publish import load_config as _lc

    if not v.triage_sections:
        raise Forbidden(f"the {v.role} view cannot triage watch items")
    _, rules, _ = _lc()
    s = get_settings().pg_schema
    app_url = None
    with lakebase.connection() as conn:
        with conn.transaction():
            row, ev, outbox = watch.act(conn, s, item_id=item_id, action=body.action, actor=v.email, may_act=v.may_act,
                                        reason=body.reason, owner=body.owner, expected_status=body.expected_status,
                                        rules=rules, source=source, app_url=app_url)
    notify.dispatch(outbox)
    now = dt.datetime.now(dt.timezone.utc)
    return {"item": watch.item_view(row, rules, now, v.see_compliance, v.may_act(row)), "event": ev}


@router.post("/watch-items/{item_id}/action")
def watch_action(item_id: str, body: WatchActionIn, request: Request, v: Viewer = Depends(viewer)) -> dict:
    return apply_watch_action(item_id, body, v)
