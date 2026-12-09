"""Watch items: the tracked findings of the weekly update (zero/negative sales, contracts, compliance).

* ``sync_from_digest`` (weekly job): create / refresh / reopen / auto-resolve items, send immediate alerts for rules
  that fire (deduplicated per item × rule), write events only on state changes.
* ``sweep`` (job + app background): age-based escalation of unacknowledged CRITICAL/HIGH items.
* ``act`` (app): governed human triage — acknowledge / assign / escalate / dismiss / resolve / reopen with a reason,
  optimistic concurrency on the expected status, every change in ``watch_item_event``.
"""
from __future__ import annotations

import datetime as dt
import logging

from backend.core import lakebase
from backend.core.errors import BadRequest, Conflict, Forbidden, NotFound
from backend.domain import cards, notify
from backend.domain.rules import (DEFAULT_SLA_H, ESCALATING, OPEN_STATUSES, SEVERITY_ORDER, UNACKED, Rule, ack_due,
                                  assess, channel_for_target, escalation_target_level, item_key, resolve_channel)

log = logging.getLogger("uc12.watch")
SYSTEM_JOB = "weekly-job"
SYSTEM_SWEEP = "escalation-sweep"


def _event(conn, s, item_id, actor, etype, frm, to, reason, source, at=None, payload=None):
    from psycopg.types.json import Jsonb

    conn.execute(f"INSERT INTO {s}.watch_item_event (event_id, item_id, at, actor, event_type, from_status, to_status, "
                 f"reason, source, payload) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                 (notify.new_id("evt"), item_id, at or dt.datetime.now(dt.timezone.utc), actor, etype, frm, to, reason,
                  source, Jsonb(payload) if payload is not None else None))


def sync_from_digest(conn, s: str, digest: dict, facts: list[dict], rules: dict[str, Rule], now: dt.datetime,
                     app_url: str | None) -> tuple[dict[str, tuple[str, str]], list[str]]:
    """→ ({item_key: (item_id, status)}, outbox ids). Runs inside the publish transaction."""
    existing = {r["item_key"]: r for r in lakebase.fetch_all(conn, f"SELECT * FROM {s}.watch_item FOR UPDATE")}
    seen: dict[str, tuple[str, str]] = {}
    outbox: list[str] = []
    did = digest["digest_id"]
    for f in facts:
        if f["section"] not in ("ZERO_NEGATIVE", "CONTRACT", "COMPLIANCE"):
            continue
        a = assess(f, rules)
        key = item_key(f)
        row = existing.get(key)
        alert_rules: list[str] = []
        if row is None:
            iid = notify.new_id("wi")
            conn.execute(
                f"INSERT INTO {s}.watch_item (item_id, item_key, section, flag, rule_id, golden_channel_id, channel_name, region, "
                f"severity, title, detail, restricted, status, escalation_level, first_seen_digest, last_seen_digest, "
                f"first_seen_at, last_seen_at, updated_at, sla_started_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'NEW',0,%s,%s,%s,%s,%s,%s)",
                (iid, key, f["section"], f.get("flag"), a.rule_id, f["golden_channel_id"], f["channel_name"], f["region"],
                 a.severity, a.title, a.detail, a.restricted, did, did, now, now, now,
                 now if a.severity in ESCALATING else None))
            _event(conn, s, iid, SYSTEM_JOB, "CREATED", None, "NEW", f"First seen in {digest['iso_week']}", "job", at=now)
            status = "NEW"
        else:
            iid, status = row["item_id"], row["status"]
            alert_rules = list(row.get("alerted_rules") or [])
            reopen = status == "RESOLVED" or (status == "DISMISSED" and
                                              SEVERITY_ORDER.get(a.severity, 0) > SEVERITY_ORDER.get(row["severity"], 0))
            if reopen:
                why = (f"Condition present again in {digest['iso_week']}" if status == "RESOLVED"
                       else f"Severity rose from {row['severity']} to {a.severity} after dismissal")
                conn.execute(f"UPDATE {s}.watch_item SET status = 'NEW', escalation_level = 0, first_seen_at = %s, "
                             f"first_seen_digest = %s, resolved_at = NULL, alerted_rules = '{{}}', sla_started_at = NULL "
                             f"WHERE item_id = %s", (now, did, iid))
                _event(conn, s, iid, SYSTEM_JOB, "REOPENED", status, "NEW", why, "job", at=now)
                status, alert_rules = "NEW", []
            conn.execute(f"UPDATE {s}.watch_item SET flag = %s, rule_id = %s, severity = %s, title = %s, detail = %s, "
                         f"restricted = %s, channel_name = %s, last_seen_digest = %s, last_seen_at = %s, updated_at = %s, "
                         f"sla_started_at = CASE WHEN sla_started_at IS NULL AND %s THEN %s ELSE sla_started_at END "
                         f"WHERE item_id = %s",
                         (f.get("flag"), a.rule_id, a.severity, a.title, a.detail, a.restricted, f["channel_name"], did,
                          now, now, a.severity in ESCALATING, now, iid))
        if a.alert and a.rule_id and a.rule_id not in alert_rules and status != "DISMISSED":
            rule = rules[a.rule_id]
            item_view = {**f, "detail": a.detail}
            card = cards.alert_card(item_view, a, rule.name, f["region"], app_url, digest)
            for ch in a.channels:
                outbox.append(notify.enqueue(conn, s, kind="ALERT", channel=resolve_channel(ch, f["region"]),
                                             subject=f"[{a.severity}] {a.title}", payload=cards.webhook_body(card),
                                             digest_id=did, item_id=iid, created_at=now))
            conn.execute(f"UPDATE {s}.watch_item SET alerted_rules = array_append(alerted_rules, %s) WHERE item_id = %s",
                         (a.rule_id, iid))
        seen[key] = (iid, status)
    for key, row in existing.items():
        if key not in seen and row["status"] in OPEN_STATUSES:
            conn.execute(f"UPDATE {s}.watch_item SET status = 'RESOLVED', resolved_at = %s, updated_at = %s WHERE item_id = %s",
                         (now, now, row["item_id"]))
            _event(conn, s, row["item_id"], SYSTEM_JOB, "AUTO_RESOLVED", row["status"], "RESOLVED",
                   f"Condition no longer present in {digest['iso_week']}", "job", at=now)
    return seen, outbox


def sla_for(row: dict, rules: dict[str, Rule]) -> tuple[int, list[str]]:
    from backend.domain.rules import COMMERCIAL_PATH, COMPLIANCE_PATH

    r = rules.get(row.get("rule_id") or "")
    sla = r.ack_sla_hours if (r and r.ack_sla_hours) else DEFAULT_SLA_H.get(row["severity"], 168)
    path = (r.escalation_path if (r and r.escalation_path)
            else (COMPLIANCE_PATH if row["section"] == "COMPLIANCE" else COMMERCIAL_PATH))
    return int(sla), list(path)


def sweep(conn, s: str, rules: dict[str, Rule], now: dt.datetime, app_url: str | None, actor: str = SYSTEM_SWEEP,
          source: str = "sweep") -> list[str]:
    """Escalate unacknowledged CRITICAL/HIGH items whose age passed their SLA. Returns new outbox ids."""
    out: list[str] = []
    rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.watch_item WHERE status = ANY(%s) AND severity = ANY(%s) FOR UPDATE",
                              (list(UNACKED), list(ESCALATING)))
    for w in rows:
        sla, path = sla_for(w, rules)
        clock = w.get("sla_started_at") or w["first_seen_at"]
        target = escalation_target_level(w["severity"], w["status"], clock, now, sla, len(path))
        if target <= w["escalation_level"]:
            continue
        who = path[target - 1]
        age_h = (now - clock).total_seconds() / 3600.0
        conn.execute(f"UPDATE {s}.watch_item SET escalation_level = %s, status = 'ESCALATED', updated_at = %s WHERE item_id = %s",
                     (target, now, w["item_id"]))
        _event(conn, s, w["item_id"], actor, "ESCALATED", w["status"], "ESCALATED",
               f"Unacknowledged for {age_h:.0f} h (SLA {sla} h) → level {target}: {who}", source, at=now,
               payload={"level": target, "target": who})
        card = cards.escalation_card(w, target, who, age_h, sla, app_url)
        out.append(notify.enqueue(conn, s, kind="ESCALATION", channel=channel_for_target(who, w["region"]),
                                  subject=f"Escalation L{target} → {who}: {w['title']}", payload=cards.webhook_body(card),
                                  item_id=w["item_id"], created_at=now))
    return out


# ───────────────────────────────────────────────────────────── human triage (app)

TRANSITIONS = {
    "ACKNOWLEDGE": ({"NEW", "ESCALATED"}, "ACKNOWLEDGED", False),
    "ASSIGN": ({"NEW", "ESCALATED", "ACKNOWLEDGED", "ASSIGNED"}, "ASSIGNED", False),
    "ESCALATE": ({"NEW", "ACKNOWLEDGED", "ASSIGNED", "ESCALATED"}, "ESCALATED", True),
    "DISMISS": ({"NEW", "ESCALATED", "ACKNOWLEDGED", "ASSIGNED"}, "DISMISSED", True),
    "RESOLVE": ({"NEW", "ESCALATED", "ACKNOWLEDGED", "ASSIGNED"}, "RESOLVED", True),
    "REOPEN": ({"DISMISSED", "RESOLVED"}, "NEW", True),
}
EVENT_OF = {"ACKNOWLEDGE": "ACKNOWLEDGED", "ASSIGN": "ASSIGNED", "ESCALATE": "ESCALATED", "DISMISS": "DISMISSED",
            "RESOLVE": "RESOLVED", "REOPEN": "REOPENED"}


def act(conn, s: str, *, item_id: str, action: str, actor: str, may_act, reason: str | None, owner: str | None,
        expected_status: str | None, rules: dict[str, Rule], source: str = "app", app_url: str | None = None) -> tuple[dict, dict, list[str]]:
    """Apply one triage action in the caller's transaction. ``may_act(row) -> bool`` encodes the view's permission.
    Raises BadRequest (400) / Forbidden (403) / NotFound (404) / Conflict (409)."""
    action = (action or "").upper()
    if action not in TRANSITIONS:
        raise BadRequest(f"unknown action {action!r}; expected one of {sorted(TRANSITIONS)}")
    allowed_from, to_status, needs_reason = TRANSITIONS[action]
    reason = (reason or "").strip()
    if needs_reason and len(reason) < 5:
        raise BadRequest(f"{action} needs a reason (at least 5 characters)", code="reason_required")
    if action == "ASSIGN" and not (owner or "").strip():
        raise BadRequest("ASSIGN needs an owner", code="reason_required")
    rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.watch_item WHERE item_id = %s FOR UPDATE", (item_id,))
    if not rows:
        raise NotFound(f"watch item {item_id} not found")
    w = rows[0]
    if not may_act(w):
        raise Forbidden(f"your current role may not act on {w['section'].lower()} items in {w['region']}")
    if expected_status and expected_status != w["status"]:
        raise Conflict(f"item is {w['status']}, not {expected_status} — refresh and try again", code="stale")
    if w["status"] not in allowed_from:
        raise Conflict(f"cannot {action.lower()} an item that is {w['status']}", code="stale")
    now = dt.datetime.now(dt.timezone.utc)
    sets = ["status = %s", "updated_at = %s"]
    params: list = [to_status, now]
    if action == "ACKNOWLEDGE":
        sets += ["acknowledged_by = %s", "acknowledged_at = %s"]
        params += [actor, now]
    if action == "ASSIGN":
        sets += ["owner = %s"]
        params += [owner.strip()]
        if not w.get("acknowledged_at"):
            sets += ["acknowledged_by = %s", "acknowledged_at = %s"]
            params += [actor, now]
    if action in ("RESOLVE", "DISMISS"):
        sets += ["resolved_at = %s"]
        params += [now]
    if action == "REOPEN":
        sets += ["resolved_at = NULL", "escalation_level = 0", "first_seen_at = %s", "sla_started_at = %s"]
        params += [now, now if w["severity"] in ESCALATING else None]
    if reason:
        sets += ["note = %s"]
        params += [reason]
    outbox: list[str] = []
    if action == "ESCALATE":
        sla, path = sla_for(w, rules)
        level = min(len(path), w["escalation_level"] + 1) if path else w["escalation_level"]
        sets += ["escalation_level = %s"]
        params += [level]
        if path and level > w["escalation_level"]:
            who = path[level - 1]
            clock = w.get("sla_started_at") or w["first_seen_at"]
            card = cards.escalation_card(w, level, who, (now - clock).total_seconds() / 3600.0, sla, app_url)
            card["body"][2]["text"] = f"Escalated manually by {actor}: {reason}"
            outbox.append(notify.enqueue(conn, s, kind="ESCALATION", channel=channel_for_target(who, w["region"]),
                                         subject=f"Escalation L{level} → {who}: {w['title']}",
                                         payload=cards.webhook_body(card), item_id=w["item_id"], created_at=now))
    conn.execute(f"UPDATE {s}.watch_item SET {', '.join(sets)} WHERE item_id = %s", (*params, item_id))
    ev = {"event_id": notify.new_id("evt"), "item_id": item_id, "at": now.isoformat(), "actor": actor,
          "event_type": EVENT_OF[action], "from_status": w["status"], "to_status": to_status,
          "reason": reason or (f"owner: {owner}" if owner else None), "source": source}
    conn.execute(f"INSERT INTO {s}.watch_item_event (event_id, item_id, at, actor, event_type, from_status, to_status, "
                 f"reason, source) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                 (ev["event_id"], item_id, now, actor, ev["event_type"], w["status"], to_status, ev["reason"], source))
    fresh = lakebase.fetch_all(conn, f"SELECT * FROM {s}.watch_item WHERE item_id = %s", (item_id,))[0]
    return fresh, ev, outbox


def item_view(row: dict, rules: dict[str, Rule], now: dt.datetime, see_detail: bool, can_act: bool) -> dict:
    sla, path = sla_for(row, rules)
    due = ack_due(row.get("sla_started_at") or row["first_seen_at"], sla) if row["severity"] in ESCALATING else None
    lvl = row["escalation_level"] or 0
    restricted = row.get("restricted") and not see_detail
    iso = lambda v: v.isoformat() if hasattr(v, "isoformat") else v  # noqa: E731
    return {
        "item_id": row["item_id"], "item_key": row["item_key"], "section": row["section"], "rule_id": row.get("rule_id"),
        "golden_channel_id": row["golden_channel_id"], "channel_name": row["channel_name"], "region": row["region"],
        "severity": row["severity"], "title": row["title"],
        "detail": "Compliance matter — details restricted to Compliance, Legal and the Division Head" if restricted else row["detail"],
        "status": row["status"], "owner": row.get("owner"), "escalation_level": lvl,
        "escalation_target": path[lvl - 1] if 0 < lvl <= len(path) else None,
        "first_seen_digest": row["first_seen_digest"], "last_seen_digest": row["last_seen_digest"],
        "first_seen_at": iso(row["first_seen_at"]), "last_seen_at": iso(row["last_seen_at"]),
        "ack_due_at": iso(due) if due else None,
        "sla_breached": bool(due and now > due and row["status"] in UNACKED),
        "acknowledged_by": row.get("acknowledged_by"), "acknowledged_at": iso(row.get("acknowledged_at")),
        "resolved_at": iso(row.get("resolved_at")), "note": None if restricted else row.get("note"), "can_act": can_act,
    }
