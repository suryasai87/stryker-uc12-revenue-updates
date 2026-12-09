"""Notification service: transactional outbox + delivery adapters.

* ``enqueue`` writes a PENDING row inside the caller's transaction (the digest, watch items and their
  notifications commit together).
* ``dispatch`` runs after commit: the Teams adapter POSTs the stored webhook body to ``TEAMS_WEBHOOK_URL``; the email
  adapter sends through SMTP (``SMTP_HOST`` …). An adapter that is not configured marks the row ``SIMULATED`` —
  never pretends to have sent it. Failures are recorded (``FAILED`` + last_error) and can be re-sent from the app.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import smtplib
import ssl
import urllib.error
import urllib.request
import uuid
from email.message import EmailMessage

from backend.core import lakebase
from backend.core.config import get_settings
from backend.domain.rules import TEAMS_TARGETS

log = logging.getLogger("uc12.notify")


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def adapters_status() -> dict:
    s = get_settings()
    teams = bool(s.teams_webhook_url)
    email = bool(s.smtp_host and s.smtp_from and s.digest_email_to)
    return {
        "teams": {"configured": teams, "mode": "LIVE" if teams else "SIMULATED",
                  "target": "Teams Workflows webhook (TEAMS_WEBHOOK_URL)" if teams else "TEAMS_WEBHOOK_URL not set — cards are stored and rendered in-app"},
        "email": {"configured": email, "mode": "LIVE" if email else "SIMULATED",
                  "target": f"SMTP {s.smtp_host} → {s.digest_email_to}" if email else "SMTP_HOST / SMTP_FROM / DIGEST_EMAIL_TO not set"},
    }


def target_label(channel: str) -> str:
    return TEAMS_TARGETS.get(channel, channel)


def enqueue(conn, s: str, *, kind: str, channel: str, subject: str, payload: dict, digest_id: str | None = None,
            item_id: str | None = None, created_at: dt.datetime | None = None) -> str:
    from psycopg.types.json import Jsonb

    mid = new_id("msg")
    medium = "email" if channel.startswith("email:") else "teams"
    conn.execute(
        f"INSERT INTO {s}.outbox (message_id, created_at, digest_id, item_id, kind, channel, target, subject, payload, status) "
        f"VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'PENDING')",
        (mid, created_at or dt.datetime.now(dt.timezone.utc), digest_id, item_id, kind, medium, target_label(channel),
         subject, Jsonb(payload)))
    return mid


def _post_teams(url: str, body: dict) -> tuple[bool, str]:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:  # noqa: S310 — operator-configured webhook URL
            code = resp.status
            return (200 <= code < 300), f"HTTP {code}"
    except urllib.error.HTTPError as exc:
        return False, f"HTTP {exc.code}: {exc.read()[:200]!r}"
    except Exception as exc:  # noqa: BLE001
        return False, f"{type(exc).__name__}: {str(exc)[:200]}"


def _send_email(payload: dict) -> tuple[bool, str]:
    s = get_settings()
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = payload["subject"], s.smtp_from, s.digest_email_to
    msg.set_content(payload.get("text") or "")
    if payload.get("html"):
        msg.add_alternative(payload["html"], subtype="html")
    try:
        with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=15) as smtp:
            smtp.starttls(context=ssl.create_default_context())
            if s.smtp_user:
                smtp.login(s.smtp_user, s.smtp_password)
            smtp.send_message(msg)
        return True, "sent"
    except Exception as exc:  # noqa: BLE001
        return False, f"{type(exc).__name__}: {str(exc)[:200]}"


def deliver(row: dict) -> tuple[str, str | None]:
    """→ (status, error). SIMULATED when the adapter is not configured."""
    s = get_settings()
    if row["channel"] == "teams":
        if not s.teams_webhook_url:
            return "SIMULATED", None
        ok, info = _post_teams(s.teams_webhook_url, row["payload"])
        return ("SENT", None) if ok else ("FAILED", info)
    if not (s.smtp_host and s.smtp_from and s.digest_email_to):
        return "SIMULATED", None
    ok, info = _send_email(row["payload"])
    return ("SENT", None) if ok else ("FAILED", info)


def dispatch(message_ids: list[str]) -> dict[str, str]:
    """Deliver PENDING/FAILED messages (after their transaction committed). Never raises."""
    out: dict[str, str] = {}
    if not message_ids:
        return out
    s = get_settings().pg_schema
    try:
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT message_id, channel, payload FROM {s}.outbox WHERE message_id = ANY(%s) "
                                            f"AND status IN ('PENDING', 'FAILED')", (message_ids,))
            for r in rows:
                status, err = deliver(r)
                conn.execute(f"UPDATE {s}.outbox SET status = %s, attempts = attempts + 1, last_error = %s, "
                             f"sent_at = CASE WHEN %s = 'SENT' THEN now() ELSE sent_at END WHERE message_id = %s",
                             (status, err, status, r["message_id"]))
                out[r["message_id"]] = status
    except Exception:  # noqa: BLE001 — rows stay PENDING and are retried by the app sweep
        log.warning("dispatch failed", exc_info=True)
    return out
