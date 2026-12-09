"""Genie Conversation API proxy (runs as the app service principal).

Known trap: under an Apps service principal Genie's query-result API often returns an EMPTY ``data_array`` although
the question succeeded and the SQL is correct. When that happens we re-execute Genie's SQL on the SQL warehouse and
label the rows ``warehouse_rerun``.
"""
from __future__ import annotations

import logging
import re
import time

from backend.core.config import get_settings, workspace_client
from backend.core.sqlrun import WarehouseRunner

log = logging.getLogger("uc12.genie")
TERMINAL = {"COMPLETED", "FAILED", "CANCELLED", "QUERY_RESULT_EXPIRED"}
MAX_ROWS = 50
SAMPLE_QUESTIONS = [
    "Who are the top 10 selling channels in APAC by rolling net revenue?",
    "Show weekly net revenue by region for the last 8 weeks",
    "Which active channels had zero or negative sales and why?",
    "Which contracts expire in the next 90 days and how much revenue do those channels bring?",
    "Which channels with open compliance issues sold the most this quarter?",
    "Compare NetSuite and Dynamics 365 revenue for consolidated channels",
]


def _api(method: str, path: str, body: dict | None = None) -> dict:
    res = workspace_client().api_client.do(method, path, body=body)
    return res if isinstance(res, dict) else {}


def ask(question: str, conversation_id: str | None, timeout_s: int = 150) -> dict:
    """→ {conversation_id, message_id, status, text, sql, columns, rows, row_count, source, error}"""
    sid = get_settings().genie_space_id
    if not sid:
        raise RuntimeError("Genie space is not configured (UC12_GENIE_SPACE_ID)")
    base = f"/api/2.0/genie/spaces/{sid}"
    if conversation_id:
        msg = _api("POST", f"{base}/conversations/{conversation_id}/messages", {"content": question})
        conv, mid = conversation_id, msg.get("id") or msg.get("message_id")
    else:
        start = _api("POST", f"{base}/start-conversation", {"content": question})
        conv, mid = start.get("conversation_id"), start.get("message_id")
    deadline = time.monotonic() + timeout_s
    msg: dict = {}
    while time.monotonic() < deadline:
        msg = _api("GET", f"{base}/conversations/{conv}/messages/{mid}")
        if msg.get("status") in TERMINAL:
            break
        time.sleep(2.0)
    status = msg.get("status") or "TIMEOUT"
    out = {"conversation_id": conv, "message_id": mid, "status": status, "text": None, "sql": None, "columns": [],
           "rows": [], "row_count": 0, "source": None, "error": None}
    if status != "COMPLETED":
        err = (msg.get("error") or {}).get("error") if isinstance(msg.get("error"), dict) else msg.get("error")
        out["error"] = str(err or f"Genie did not complete ({status})")[:500]
        return out
    texts, att_id = [], None
    for att in msg.get("attachments") or []:
        if att.get("text"):
            texts.append(att["text"].get("content") or "")
        if att.get("query"):
            q = att["query"]
            out["sql"] = q.get("query")
            if q.get("description"):
                texts.append(q["description"])
            att_id = att.get("attachment_id") or att.get("id")
    out["text"] = "\n\n".join(t for t in texts if t) or None
    if out["sql"] and att_id:
        try:
            qr = _api("GET", f"{base}/conversations/{conv}/messages/{mid}/attachments/{att_id}/query-result")
            sr = qr.get("statement_response") or {}
            cols = [c.get("name") for c in ((sr.get("manifest") or {}).get("schema") or {}).get("columns") or []]
            data = ((sr.get("result") or {}).get("data_array")) or []
            if cols and data:
                out.update(columns=cols, rows=data[:MAX_ROWS], row_count=len(data), source="genie")
        except Exception as exc:  # noqa: BLE001
            log.info("Genie query-result failed (%s) — re-running on the warehouse", exc)
    if out["sql"] and not out["rows"]:
        rows = WarehouseRunner().query(f"SELECT * FROM ({_strip(out['sql'])}) AS genie_q LIMIT {MAX_ROWS + 1}", timeout_s=90)
        cols = list(rows[0].keys()) if rows else []
        out.update(columns=cols, rows=[[r[c] for c in cols] for r in rows[:MAX_ROWS]], row_count=len(rows),
                   source="warehouse_rerun")
    elif out["sql"] is None:
        out["source"] = "genie"
    return out


def _strip(sql: str) -> str:
    return re.sub(r";\s*$", "", sql.strip())
