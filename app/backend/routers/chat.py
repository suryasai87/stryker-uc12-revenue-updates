"""Chat (Genie over gold, proxied through the app SP) and the explain-this-item agent."""
from __future__ import annotations

import datetime as dt
import logging
import threading

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from backend.core import lakebase
from backend.core.config import get_settings, workspace_host
from backend.core.errors import BadRequest, NotFound, StoreUnavailable
from backend.core.identity import Viewer, viewer
from backend.core.reader import read
from backend.domain import agent, genie, notify, redact, store, watch
from backend.domain.publish import load_config

log = logging.getLogger("uc12.chat")
router = APIRouter(prefix="/api")


def _msg(r: dict) -> dict:
    return {"message_id": r["message_id"], "thread_id": r["thread_id"], "at": store.iso(r["at"]), "actor": r["actor"],
            "question": r["question"], "status": r["status"], "answer_text": r.get("answer_text"), "sql": r.get("sql"),
            "columns": r.get("columns") or [], "rows": r.get("rows") or [], "row_count": r.get("row_count") or 0,
            "source": r.get("source"), "genie_conversation_id": r.get("genie_conversation_id"), "error": r.get("error"),
            "view_note": r.get("view_note")}


@router.get("/chat/suggestions")
def suggestions(v: Viewer = Depends(viewer)) -> dict:
    sid = get_settings().genie_space_id or None
    host = workspace_host()
    qs = list(genie.SAMPLE_QUESTIONS)
    if v.role == "REGIONAL_LEAD" and v.region:
        qs = [q.replace("APAC", v.region) for q in qs]
    return read("chat.suggestions", ("live", lambda: {"genie_space_id": sid,
                                                      "genie_url": f"{host}/genie/rooms/{sid}" if (sid and host) else None,
                                                      "questions": qs}))


class AskIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    question: str = Field(min_length=3, max_length=1000)
    thread_id: str | None = None


def _run_genie(message_id: str, question: str, conv: str | None, v: Viewer) -> None:
    from psycopg.types.json import Jsonb

    s = get_settings().pg_schema
    q = question
    if v.role == "REGIONAL_LEAD" and v.region:
        q = f"{question} (Answer for the {v.region} region only.)"
    try:
        res = genie.ask(q, conv)
        rows, note = redact.rows_for(res["columns"], res["rows"], v)
        status = "COMPLETED" if res["status"] == "COMPLETED" else "FAILED"
        vals = (status, redact.text_for(res["text"], v), res["sql"], Jsonb(res["columns"]), Jsonb(rows),
                len(rows) if note else res["row_count"], res["source"], res["conversation_id"], res["message_id"],
                res["error"], note, message_id)
    except Exception as exc:  # noqa: BLE001
        log.warning("genie ask failed: %s", exc)
        vals = ("FAILED", None, None, Jsonb([]), Jsonb([]), 0, None, conv, None, f"{type(exc).__name__}: {str(exc)[:300]}",
                None, message_id)
    try:
        with lakebase.connection() as conn:
            conn.execute(f"UPDATE {s}.chat_message SET status = %s, answer_text = %s, sql = %s, columns = %s, rows = %s, "
                         f"row_count = %s, source = %s, genie_conversation_id = %s, genie_message_id = %s, error = %s, "
                         f"view_note = %s WHERE message_id = %s", vals)
    except Exception:  # noqa: BLE001
        log.warning("could not store chat answer %s", message_id, exc_info=True)


@router.post("/chat/ask")
def ask(body: AskIn, v: Viewer = Depends(viewer)) -> dict:
    if not get_settings().genie_space_id:
        raise StoreUnavailable("the Genie space is not configured for this deployment", code="not_configured")
    s = get_settings().pg_schema
    mid = notify.new_id("cm")
    conv = None
    with lakebase.connection() as conn:
        tid = body.thread_id
        if tid:
            prev = lakebase.fetch_all(conn, f"SELECT actor, genie_conversation_id FROM {s}.chat_message WHERE thread_id = %s "
                                            f"ORDER BY at DESC", (tid,))
            if not prev or prev[0]["actor"] != v.email:
                raise NotFound("thread not found")
            conv = next((p["genie_conversation_id"] for p in prev if p["genie_conversation_id"]), None)
        else:
            tid = notify.new_id("th")
        conn.execute(f"INSERT INTO {s}.chat_message (message_id, thread_id, actor, view_role, question, status) "
                     f"VALUES (%s,%s,%s,%s,%s,'RUNNING')", (mid, tid, v.email, v.label, body.question.strip()))
        row = lakebase.fetch_all(conn, f"SELECT * FROM {s}.chat_message WHERE message_id = %s", (mid,))[0]
    threading.Thread(target=_run_genie, args=(mid, body.question.strip(), conv, v), daemon=True).start()
    return {"message": _msg(row)}


@router.get("/chat/messages/{message_id}")
def chat_message(message_id: str, v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.chat_message WHERE message_id = %s AND actor = %s", (message_id, v.email))
        return _msg(rows[0]) if rows else None
    return read("chat.message", ("lakebase", live))


@router.get("/chat/threads")
def threads(v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT thread_id, min(question) FILTER (WHERE at = first_at) AS title, max(at) AS last_at, "
                                            f"count(*) AS messages FROM (SELECT *, min(at) OVER (PARTITION BY thread_id) AS first_at "
                                            f"FROM {s}.chat_message WHERE actor = %s) t GROUP BY thread_id ORDER BY max(at) DESC LIMIT 30",
                                      (v.email,))
        return [{"thread_id": r["thread_id"], "title": (r["title"] or "")[:90], "last_at": store.iso(r["last_at"]),
                 "messages": r["messages"]} for r in rows]
    return read("chat.threads", ("lakebase", live), empty=[])


@router.get("/chat/threads/{thread_id}")
def thread(thread_id: str, v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.chat_message WHERE thread_id = %s AND actor = %s ORDER BY at",
                                      (thread_id, v.email))
        return [_msg(r) for r in rows]
    return read("chat.thread", ("lakebase", live), empty=[])


# ───────────────────────────── agent

class ExplainIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    digest_id: str
    item_key: str


@router.post("/agent/explain")
def explain(body: ExplainIn, v: Viewer = Depends(viewer)) -> dict:
    d = redact.digest_for(store.digest_lakebase(body.digest_id), v)
    if d is None:
        raise NotFound(f"digest {body.digest_id} not found")
    sec = d["sections"]
    items = [i for k in ("top", "bottom") for lst in sec[k].values() for i in lst] + \
            [i for k in ("zero_negative", "contracts", "compliance") for i in sec[k]]
    item = next((i for i in items if i["item_key"] == body.item_key), None)
    if item is None:
        raise NotFound("item not in this digest (or outside your view)")
    return {"run": agent.start(item, d, v)}


@router.get("/agent/runs/{run_id}")
def agent_run(run_id: str, v: Viewer = Depends(viewer)) -> dict:
    return read("agent.run", ("lakebase", lambda: agent.get_run(run_id, v)))


class ConfirmIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirmation_token: str
    idempotency_key: str


@router.post("/agent/runs/{run_id}/confirm")
def confirm(run_id: str, body: ConfirmIn, v: Viewer = Depends(viewer)) -> dict:
    s = get_settings().pg_schema
    _, rules, _ = load_config()

    def apply_fn(conn, prop: dict, status_at_proposal: str) -> dict:
        row, ev, outbox = watch.act(conn, s, item_id=prop["item_id"], action=prop["action"], actor=v.email, may_act=v.may_act,
                                    reason=f"Agent proposal confirmed: {prop['reason']}", owner=prop.get("owner"),
                                    expected_status=status_at_proposal, rules=rules, source="agent_proposal")
        return {"item": watch.item_view(row, rules, dt.datetime.now(dt.timezone.utc), v.see_compliance, v.may_act(row)),
                "outbox": outbox}

    if not v.triage_sections:
        raise BadRequest(f"the {v.role} view cannot triage watch items", code="forbidden", status=403)
    res = agent.confirm(run_id, body.confirmation_token, body.idempotency_key, v, apply_fn)
    notify.dispatch(res.pop("outbox", []) or [])
    return res
