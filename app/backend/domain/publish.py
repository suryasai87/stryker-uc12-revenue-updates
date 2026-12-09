"""Publish one weekly digest: gold (Unity Catalog) → digest + watch items + notifications (Lakebase) → adapters.

Called by the job's last task (``SparkRunner``) and by the local bootstrap (``WarehouseRunner``). One Lakebase
transaction stores the digest, refreshes the watch items, queues the Teams card + email + alerts + escalations; the
adapters run after commit (transactional outbox). Re-running an older week only stores that digest (it never
becomes current and never touches watch items).
"""
from __future__ import annotations

import datetime as dt
import logging

from backend.core import lakebase
from backend.core.config import get_settings
from backend.core.sqlrun import Runner
from backend.domain import cards, notify, watch
from backend.domain.digest import build_digest
from backend.domain.rules import Rule, default_rules
from backend.domain.schema import DEFAULT_SETTINGS
from backend.pipeline.medallion import DigestParams

log = logging.getLogger("uc12.publish")


def load_config(conn=None) -> tuple[dict[str, int], dict[str, Rule], str]:
    """Governed digest settings + alert rules from Lakebase; defaults when the store is unreachable."""
    s = get_settings().pg_schema
    try:
        if conn is None:
            with lakebase.connection() as c:
                return load_config(c)
        settings = {r["key"]: int(r["value"]) for r in lakebase.fetch_all(conn, f"SELECT key, value FROM {s}.digest_setting")}
        rules = {r["rule_id"]: Rule.from_row(r) for r in lakebase.fetch_all(conn, f"SELECT * FROM {s}.alert_rule")}
        if settings and rules:
            return {**{k[0]: k[1] for k in DEFAULT_SETTINGS}, **settings}, rules, "lakebase"
    except Exception as exc:  # noqa: BLE001
        log.warning("governed config unavailable, using defaults: %s", exc)
    return {k[0]: k[1] for k in DEFAULT_SETTINGS}, default_rules(), "defaults"


def params_from(as_of: dt.date, settings: dict[str, int]) -> DigestParams:
    return DigestParams(as_of=as_of, top_n=settings["top_n"], bottom_n=settings["bottom_n"],
                        rolling_weeks=settings["rolling_weeks"],
                        contract_horizon_days=settings["contract_horizon_days"]).validate()


def last_sunday(today: dt.date) -> dt.date:
    return today - dt.timedelta(days=(today.weekday() + 1) % 7)


def resolve_as_of(runner: Runner, fq: str, param: str | None, today: dt.date | None = None) -> dt.date:
    """'auto' → the latest complete week (Mon–Sun) that the ERP extracts cover; else a validated Sunday."""
    p = (param or "auto").strip().lower()
    if p != "auto":
        d = dt.date.fromisoformat(p)
        if d.weekday() != 6:
            raise ValueError(f"as_of_week {d} is not a Sunday")
        return d
    today = today or dt.datetime.now(dt.timezone.utc).date()
    cap = last_sunday(today)
    rows = runner.query(f"SELECT greatest((SELECT max(trandate) FROM {fq}.bronze_netsuite_transaction), "
                        f"(SELECT max(INVOICEDATE) FROM {fq}.bronze_d365_custinvoicejour)) AS hw")
    hw = rows[0].get("hw") if rows else None
    if not hw:
        return cap
    hw_d = dt.date.fromisoformat(str(hw)[:10])
    hw_sunday = hw_d + dt.timedelta(days=(6 - hw_d.weekday()) % 7)
    return min(cap, hw_sunday)


def read_gold(runner: Runner, fq: str, p: DigestParams) -> dict:
    score = runner.query(f"SELECT * FROM {fq}.gold_channel_scorecard")
    if not score or str(score[0]["as_of_week_end"])[:10] != p.as_of.isoformat():
        raise RuntimeError(f"gold_channel_scorecard is not built for {p.as_of} "
                           f"(found {score[0]['as_of_week_end'] if score else 'no rows'}) — run build_gold first")
    return {
        "scorecard": score,
        "facts": runner.query(f"SELECT * FROM {fq}.gold_weekly_update_facts"),
        "checks": runner.query(f"SELECT * FROM {fq}.gold_dq_check_result"),
        "exceptions": runner.query(f"SELECT * FROM {fq}.silver_dq_exception"),
    }


def _jsonable(d: dict) -> dict:
    return d


def publish(runner: Runner, fq: str, p: DigestParams, *, run_id: int | None, run_url: str | None, trigger: str,
            requested_by: str | None, rules: dict[str, Rule], app_url: str | None, now: dt.datetime | None = None) -> dict:
    from psycopg.types.json import Jsonb

    s = get_settings().pg_schema
    gold = read_gold(runner, fq, p)
    if now is None:
        now = (dt.datetime.combine(p.as_of + dt.timedelta(days=1), dt.time(7, 0), tzinfo=dt.timezone.utc)
               if trigger == "BACKFILL" else dt.datetime.now(dt.timezone.utc))
    digest_id = f"dg-{p.iso_week.lower()}-{run_id or notify.new_id('local').split('-')[1]}"
    outbox_ids: list[str] = []
    with lakebase.connection() as conn:
        with conn.transaction():
            conn.execute(f"LOCK TABLE {s}.digest IN SHARE ROW EXCLUSIVE MODE")
            prev_rows = lakebase.fetch_all(conn, f"SELECT digest_id, iso_week, summary, sections, wow FROM {s}.digest "
                                                 f"WHERE as_of_week_end < %s ORDER BY as_of_week_end DESC, published_at DESC LIMIT 1",
                                           (p.as_of,))
            prev = None
            if prev_rows:
                pr = prev_rows[0]
                prev = {"digest_id": pr["digest_id"], "iso_week": pr["iso_week"], "summary": pr["summary"],
                        "sections": pr["sections"], "ranks": (pr["sections"] or {}).get("ranks") or {}}
            latest = lakebase.fetch_all(conn, f"SELECT max(as_of_week_end) AS m FROM {s}.digest")[0]["m"]
            becomes_current = latest is None or p.as_of >= latest
            d = build_digest(p, gold["scorecard"], gold["facts"], gold["checks"], gold["exceptions"], prev, rules,
                             {"digest_id": digest_id, "run_id": run_id, "run_url": run_url, "trigger": trigger,
                              "requested_by": requested_by, "published_at": now})
            if becomes_current:
                seen, alert_ids = watch.sync_from_digest(conn, s, d, gold["facts"], rules, now, app_url)
                outbox_ids += alert_ids
                for sec in ("zero_negative", "contracts", "compliance"):
                    for it in d["sections"][sec]:
                        if it["item_key"] in seen:
                            it["watch_item_id"], it["watch_status"] = seen[it["item_key"]]
                conn.execute(f"UPDATE {s}.digest SET is_current = false WHERE is_current")
            d["is_current"] = becomes_current
            card = cards.digest_card(d, app_url)
            digest_msgs = [
                notify.enqueue(conn, s, kind="WEEKLY_DIGEST", channel="teams:division-head",
                               subject=f"Weekly revenue update · {d['iso_week']}", payload=cards.webhook_body(card),
                               digest_id=digest_id, created_at=now),
                notify.enqueue(conn, s, kind="WEEKLY_DIGEST", channel="email:division-head",
                               subject=f"Weekly revenue update · {d['iso_week']}",
                               payload=cards.digest_email(d, app_url, get_settings().digest_email_to or "Division Head distribution list"),
                               digest_id=digest_id, created_at=now),
            ]
            d["outbox_message_ids"] = digest_msgs + outbox_ids
            sections = {**d["sections"], "ranks": d["ranks"]}
            conn.execute(
                f"INSERT INTO {s}.digest (digest_id, run_id, run_url, as_of_week_end, iso_week, week_label, window_start, "
                f"window_end, trigger, requested_by, published_at, is_current, settings, summary, sections, wow, dq, "
                f"outbox_message_ids) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (digest_id, run_id, run_url, p.as_of, d["iso_week"], d["week_label"], p.window_start, p.as_of, trigger,
                 requested_by, now, becomes_current, Jsonb(d["settings"]), Jsonb(d["summary"]), Jsonb(sections),
                 Jsonb(d["wow"]), Jsonb(d["dq"]), d["outbox_message_ids"]))
            if becomes_current:
                outbox_ids += watch.sweep(conn, s, rules, now, app_url, actor=watch.SYSTEM_SWEEP, source="job")
            if run_id:
                conn.execute(f"UPDATE {s}.job_run SET digest_id = %s WHERE run_id = %s", (digest_id, run_id))
    delivered = notify.dispatch(digest_msgs + outbox_ids)
    log.info("published %s (%s, current=%s): %d outbox messages %s", digest_id, p.iso_week, becomes_current,
             len(delivered), sorted(set(delivered.values())))
    return {"digest_id": digest_id, "iso_week": p.iso_week, "is_current": becomes_current,
            "messages": delivered, "card_bytes": cards.card_size(card)}
