"""Lakebase app schema (owned by the app service principal): idempotent migrations + seed-if-empty of the
governed settings and alert rules. Runs at app startup as the SP, so the SP creates and owns the schema.

Every table stays ≤ 100 rows in the demo: a digest is ONE row (sections as JSONB — an immutable snapshot of what
the Division Head was sent that week), watch items are deduplicated by item_key, events are only written on state
changes (not on every weekly re-sighting).
"""
from __future__ import annotations

import logging
import os

from backend.core import lakebase
from backend.core.config import get_settings

log = logging.getLogger("uc12.schema")

TABLES = [
    ("app_role_grant", """CREATE TABLE IF NOT EXISTS {s}.app_role_grant (
        email text NOT NULL, role text NOT NULL, region text, granted_by text NOT NULL,
        granted_at timestamptz NOT NULL DEFAULT now(), reason text, PRIMARY KEY (email, role))""",
     "In-app role grants (Division Head, Regional Lead + region, Compliance, RevOps, Admin)"),
    ("access_audit", """CREATE TABLE IF NOT EXISTS {s}.access_audit (
        audit_id text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL, action text NOT NULL,
        target_email text NOT NULL, role text NOT NULL, region text, reason text NOT NULL)""",
     "Append-only audit of every role grant and revoke"),
    ("digest_setting", """CREATE TABLE IF NOT EXISTS {s}.digest_setting (
        key text PRIMARY KEY, value integer NOT NULL, unit text NOT NULL, description text NOT NULL,
        min_value integer NOT NULL, max_value integer NOT NULL, version integer NOT NULL DEFAULT 1,
        updated_by text, updated_at timestamptz)""",
     "Governed digest parameters read by the weekly job (top N, bottom N, rolling weeks, contract horizon)"),
    ("alert_rule", """CREATE TABLE IF NOT EXISTS {s}.alert_rule (
        rule_id text PRIMARY KEY, name text NOT NULL, description text NOT NULL, section text NOT NULL,
        enabled boolean NOT NULL DEFAULT true, severity text NOT NULL, threshold_value numeric, threshold_unit text,
        channels text[] NOT NULL DEFAULT '{{}}', ack_sla_hours integer NOT NULL, escalation_path text[] NOT NULL DEFAULT '{{}}',
        version integer NOT NULL DEFAULT 1, updated_by text, updated_at timestamptz)""",
     "Governed alert rules: thresholds, severity, Teams/email routing, acknowledgement SLA and escalation path"),
    ("rule_change", """CREATE TABLE IF NOT EXISTS {s}.rule_change (
        change_id text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL, target text NOT NULL,
        key text NOT NULL, old_value jsonb, new_value jsonb, reason text NOT NULL)""",
     "Change history of every alert-rule and digest-setting edit (who, when, old → new, reason)"),
    ("digest", """CREATE TABLE IF NOT EXISTS {s}.digest (
        digest_id text PRIMARY KEY, run_id bigint, run_url text, as_of_week_end date NOT NULL, iso_week text NOT NULL,
        week_label text NOT NULL, window_start date NOT NULL, window_end date NOT NULL, trigger text NOT NULL,
        requested_by text, published_at timestamptz NOT NULL, is_current boolean NOT NULL DEFAULT false,
        settings jsonb NOT NULL, summary jsonb NOT NULL, sections jsonb NOT NULL, wow jsonb NOT NULL, dq jsonb NOT NULL,
        outbox_message_ids text[] NOT NULL DEFAULT '{{}}')""",
     "Published weekly digests (one row per job run): immutable snapshot of the four sections, KPIs, WoW and DQ"),
    ("watch_item", """CREATE TABLE IF NOT EXISTS {s}.watch_item (
        item_id text PRIMARY KEY, item_key text NOT NULL, section text NOT NULL, flag text, rule_id text,
        golden_channel_id text NOT NULL, channel_name text NOT NULL, region text NOT NULL, severity text NOT NULL,
        title text NOT NULL, detail text NOT NULL, restricted boolean NOT NULL DEFAULT false, status text NOT NULL,
        owner text, escalation_level integer NOT NULL DEFAULT 0, first_seen_digest text NOT NULL,
        last_seen_digest text NOT NULL, first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL,
        acknowledged_by text, acknowledged_at timestamptz, resolved_at timestamptz, note text,
        alerted_rules text[] NOT NULL DEFAULT '{{}}', sla_started_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now())""",
     "Tracked watch items (zero/negative sales, contracts, compliance) with triage state and escalation level"),
    ("watch_item_event", """CREATE TABLE IF NOT EXISTS {s}.watch_item_event (
        event_id text PRIMARY KEY, item_id text NOT NULL, at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL,
        event_type text NOT NULL, from_status text, to_status text, reason text, source text NOT NULL,
        payload jsonb)""",
     "Append-only change history of watch items (created, acknowledged, assigned, escalated, dismissed, resolved)"),
    ("outbox", """CREATE TABLE IF NOT EXISTS {s}.outbox (
        message_id text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(), digest_id text, item_id text,
        kind text NOT NULL, channel text NOT NULL, target text NOT NULL, subject text NOT NULL, payload jsonb NOT NULL,
        status text NOT NULL, attempts integer NOT NULL DEFAULT 0, last_error text, sent_at timestamptz)""",
     "Notification outbox: Teams Adaptive Cards and emails (SENT, FAILED or SIMULATED when no webhook/SMTP is configured)"),
    ("job_run", """CREATE TABLE IF NOT EXISTS {s}.job_run (
        run_id bigint PRIMARY KEY, job_id bigint, requested_by text NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(),
        as_of_param text NOT NULL, state text, result_state text, digest_id text, finished_at timestamptz, run_url text)""",
     "Weekly-job runs started from the app (Run now), with requester and outcome"),
    ("chat_message", """CREATE TABLE IF NOT EXISTS {s}.chat_message (
        message_id text PRIMARY KEY, thread_id text NOT NULL, at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL,
        view_role text, question text NOT NULL, status text NOT NULL, answer_text text, sql text, columns jsonb,
        rows jsonb, row_count integer, source text, genie_conversation_id text, genie_message_id text, error text,
        view_note text)""",
     "Chat turns (question + Genie answer, SQL and up to 50 result rows) per user thread"),
    ("agent_run", """CREATE TABLE IF NOT EXISTS {s}.agent_run (
        run_id text PRIMARY KEY, actor text NOT NULL, view_role text, digest_id text NOT NULL, item_key text NOT NULL,
        status text NOT NULL, steps jsonb NOT NULL DEFAULT '[]', result jsonb, error text, model text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz)""",
     "Explain-this-item agent runs (persisted steps and typed result; polled by the UI)"),
    ("agent_action", """CREATE TABLE IF NOT EXISTS {s}.agent_action (
        action_id text PRIMARY KEY, run_id text NOT NULL, token_id text NOT NULL, idempotency_key text NOT NULL,
        actor text NOT NULL, item_id text NOT NULL, action text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now(),
        result jsonb NOT NULL)""",
     "Agent proposals the user confirmed (one use per signed token, idempotent per key)"),
]
INDEXES = [
    "ALTER TABLE {s}.watch_item ADD COLUMN IF NOT EXISTS sla_started_at timestamptz",
    "CREATE UNIQUE INDEX IF NOT EXISTS watch_item_key_uq ON {s}.watch_item (item_key)",
    "CREATE INDEX IF NOT EXISTS watch_item_event_item ON {s}.watch_item_event (item_id, at)",
    "CREATE INDEX IF NOT EXISTS digest_asof ON {s}.digest (as_of_week_end DESC, published_at DESC)",
    "CREATE UNIQUE INDEX IF NOT EXISTS digest_one_current ON {s}.digest (is_current) WHERE is_current",
    "CREATE UNIQUE INDEX IF NOT EXISTS agent_action_token_uq ON {s}.agent_action (token_id)",
    "CREATE UNIQUE INDEX IF NOT EXISTS agent_action_idem_uq ON {s}.agent_action (run_id, idempotency_key)",
    "CREATE INDEX IF NOT EXISTS outbox_created ON {s}.outbox (created_at DESC)",
    "CREATE INDEX IF NOT EXISTS chat_thread ON {s}.chat_message (thread_id, at)",
]
REQUIRED_INDEXES = ("watch_item_key_uq", "digest_one_current", "agent_action_token_uq", "agent_action_idem_uq")

DEFAULT_SETTINGS = [
    ("top_n", 10, "channels", "Top selling channels listed per region", 3, 25),
    ("bottom_n", 10, "channels", "Bottom selling channels (positive net revenue, outside the top N) listed per region", 3, 25),
    ("rolling_weeks", 13, "weeks", "Rolling window for net revenue (13 weeks ≈ one fiscal quarter)", 4, 26),
    ("contract_horizon_days", 90, "days", "Contracts ending within this many days of the as-of date are flagged", 30, 180),
]
REGIONAL = "teams:regional"
DEFAULT_RULES = [
    ("COMPLIANCE_HIGH_REVENUE", "High-severity compliance matter on a material channel",
     "An open HIGH-severity legal/compliance case on a channel whose rolling net revenue is at or above the threshold.",
     "COMPLIANCE", "CRITICAL", 250000, "USD", ["teams:compliance", "teams:division-head"], 24,
     ["Regional Compliance Lead", "Division Head", "Chief Compliance Officer"]),
    ("MDM_BLOCK_STILL_INVOICING", "MDM legal block not propagated to the ERP",
     "Channel is BLOCKED in the Global MDM box but an ERP kept invoicing after the block date.",
     "COMPLIANCE", "CRITICAL", 0, "USD", ["teams:compliance", "teams:division-head"], 24,
     ["Regional Compliance Lead", "Division Head", "Chief Compliance Officer"]),
    ("CONTRACT_EXPIRING_NO_RENEWAL", "Contract expiring without renewal",
     "Contract ends within the threshold, does not auto-renew and no renewal is in negotiation.",
     "CONTRACT", "HIGH", 30, "days", [REGIONAL], 72, ["Regional Lead", "Division Head"]),
    ("CONTRACT_EXPIRED_SELLING", "Selling without a contract in force",
     "Revenue invoiced after the channel's last contract expired, with no contract in force.",
     "CONTRACT", "HIGH", 0, "USD", [REGIONAL, "teams:compliance"], 48, ["Regional Lead", "Division Head"]),
    ("NEGATIVE_NET_REVENUE", "Negative net revenue on an active channel",
     "Credit memos exceed invoices over the rolling window by more than the threshold.",
     "ZERO_NEGATIVE", "HIGH", 10000, "USD", [REGIONAL], 72, ["Regional Lead", "Division Head"]),
    ("ACTIVE_ZERO_SALES", "Active channel with zero sales",
     "Channel is ACTIVE in MDM but has no net revenue in the rolling window (digest only, no immediate alert).",
     "ZERO_NEGATIVE", "MEDIUM", 0, "USD", [], 168, ["Regional Lead", "Division Head"]),
    ("WEEKLY_DIGEST_DELIVERY", "Weekly Division Head update",
     "Delivery of the weekly digest card (Teams) and email every Monday 07:00 UTC after the job publishes.",
     "TOP", "INFO", None, None, ["teams:division-head", "email:division-head"], 0, []),
]


def statements(s: str) -> list[str]:
    out = [f'CREATE SCHEMA IF NOT EXISTS {s}']
    out += [ddl.format(s=s) for _, ddl, _ in TABLES]
    out += [i.format(s=s) for i in INDEXES]
    out += [f"COMMENT ON TABLE {s}.{name} IS '{comment.replace(chr(39), chr(39) * 2)}'" for name, _, comment in TABLES]
    return out


def migrate() -> dict:
    """Create/upgrade the schema, seed governed defaults if empty, grant the job publisher. Returns a status dict."""
    s = get_settings().pg_schema
    with lakebase.connection() as conn:
        with conn.transaction():
            for stmt in statements(s):
                conn.execute(stmt)
            seed_defaults(conn, s)
        missing = check_indexes(conn, s)
        granted = grant_publisher(conn, s)
    return {"status": "ok" if not missing else "degraded", "missing_indexes": missing, "publisher_grant": granted}


def seed_defaults(conn, s: str) -> None:
    for key, value, unit, desc, lo, hi in DEFAULT_SETTINGS:
        conn.execute(f"INSERT INTO {s}.digest_setting (key, value, unit, description, min_value, max_value) "
                     f"VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (key) DO NOTHING", (key, value, unit, desc, lo, hi))
    for (rid, name, desc, section, sev, thr, unit, channels, sla, path) in DEFAULT_RULES:
        conn.execute(f"INSERT INTO {s}.alert_rule (rule_id, name, description, section, enabled, severity, threshold_value, "
                     f"threshold_unit, channels, ack_sla_hours, escalation_path) VALUES (%s,%s,%s,%s,true,%s,%s,%s,%s,%s,%s) "
                     f"ON CONFLICT (rule_id) DO NOTHING", (rid, name, desc, section, sev, thr, unit, channels, sla, path))


def check_indexes(conn, s: str) -> list[str]:
    rows = lakebase.fetch_all(conn, "SELECT indexname FROM pg_indexes WHERE schemaname = %s", (s,))
    have = {r["indexname"] for r in rows}
    return [i for i in REQUIRED_INDEXES if i not in have]


def grant_publisher(conn, s: str) -> str:
    """The weekly job publishes digests as its run identity (the deployer). Grant it DML explicitly so the design
    does not depend on that identity holding databricks_superuser (pg_write_all_data)."""
    role = os.environ.get("UC12_PUBLISHER_PG_ROLE", "").strip()
    if not role or role == "none":
        return "not configured"
    exists = lakebase.fetch_all(conn, "SELECT 1 FROM pg_roles WHERE rolname = %s", (role,))
    if not exists:
        return f"role {role} not found"
    from psycopg import sql

    ident = sql.Identifier(role)
    schema = sql.Identifier(s)
    try:
        conn.execute(sql.SQL("GRANT USAGE ON SCHEMA {} TO {}").format(schema, ident))
        conn.execute(sql.SQL("GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA {} TO {}").format(schema, ident))
        conn.execute(sql.SQL("ALTER DEFAULT PRIVILEGES IN SCHEMA {} GRANT SELECT, INSERT, UPDATE ON TABLES TO {}").format(schema, ident))
    except Exception as exc:  # noqa: BLE001 — a grant failure must not stop the app
        log.warning("publisher grant failed: %s", exc)
        return f"failed: {type(exc).__name__}"
    return "granted"
