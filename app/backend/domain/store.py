"""Read helpers for the operational store (Lakebase) and the analytical store (UC via the warehouse)."""
from __future__ import annotations

import datetime as dt
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from backend.core import lakebase
from backend.core.config import get_settings
from backend.core.sqlrun import WarehouseRunner

log = logging.getLogger("uc12.store")


def iso(v: Any) -> Any:
    if isinstance(v, (dt.datetime, dt.date)):
        return v.isoformat()
    return v


def row_iso(r: dict) -> dict:
    return {k: iso(v) for k, v in r.items()}


DIGEST_COLS = ("digest_id, run_id, run_url, as_of_week_end, iso_week, week_label, window_start, window_end, trigger, "
               "requested_by, published_at, is_current, settings, summary, sections, wow, dq, outbox_message_ids")


def _digest_from_row(r: dict) -> dict:
    d = row_iso(r)
    d["outbox_message_ids"] = list(r.get("outbox_message_ids") or [])
    d["view_note"] = None
    return d


def overlay_watch(conn, d: dict) -> dict:
    """Replace the publish-time watch status with the live one (triage happens after publishing)."""
    s = get_settings().pg_schema
    live = {r["item_key"]: r for r in lakebase.fetch_all(conn, f"SELECT item_id, item_key, status FROM {s}.watch_item")}
    for key in ("zero_negative", "contracts", "compliance"):
        for it in d["sections"].get(key, []):
            w = live.get(it["item_key"])
            if w and (it.get("watch_item_id") in (None, w["item_id"])):
                it["watch_item_id"], it["watch_status"] = w["item_id"], w["status"]
    return d


def digest_lakebase(digest_id: str | None) -> dict | None:
    s = get_settings().pg_schema
    with lakebase.connection() as conn:
        if digest_id:
            rows = lakebase.fetch_all(conn, f"SELECT {DIGEST_COLS} FROM {s}.digest WHERE digest_id = %s", (digest_id,))
        else:
            rows = lakebase.fetch_all(conn, f"SELECT {DIGEST_COLS} FROM {s}.digest WHERE is_current LIMIT 1")
        if not rows:
            return None
        d = _digest_from_row(rows[0])
        return overlay_watch(conn, d) if d.get("is_current") else d


def digest_list_lakebase() -> list[dict]:
    s = get_settings().pg_schema
    with lakebase.connection() as conn:
        rows = lakebase.fetch_all(conn, f"SELECT digest_id, run_id, iso_week, week_label, as_of_week_end, trigger, requested_by, "
                                        f"published_at, is_current, summary, wow FROM {s}.digest "
                                        f"ORDER BY as_of_week_end DESC, published_at DESC LIMIT 60")
    return [row_iso(r) for r in rows]


def digest_from_gold() -> dict:
    """Warehouse tier: assemble the current week's digest live from gold (no history → no week-over-week)."""
    from backend.domain.digest import build_digest
    from backend.domain.publish import load_config, params_from

    s = get_settings()
    r = WarehouseRunner()
    score = r.query(f"SELECT * FROM {s.fq}.gold_channel_scorecard")
    if not score:
        raise LookupError("gold_channel_scorecard is empty")
    as_of = dt.date.fromisoformat(str(score[0]["as_of_week_end"])[:10])
    settings, rules, _ = load_config()
    p = params_from(as_of, settings)
    facts = r.query(f"SELECT * FROM {s.fq}.gold_weekly_update_facts")
    checks = r.query(f"SELECT * FROM {s.fq}.gold_dq_check_result")
    exc = r.query(f"SELECT * FROM {s.fq}.silver_dq_exception")
    d = build_digest(p, score, facts, checks, exc, None, rules,
                     {"digest_id": f"live-{p.iso_week.lower()}", "trigger": "LIVE_FROM_GOLD",
                      "published_at": dt.datetime.now(dt.timezone.utc)})
    return d


def channel_detail_warehouse(gid: str) -> dict | None:
    s = get_settings()
    r = WarehouseRunner()
    t = s.fq
    qs = {
        "channel": f"SELECT * FROM {t}.silver_channel WHERE golden_channel_id = :g",
        "weekly": f"SELECT week_start, iso_week, net_usd, invoice_usd, credit_usd FROM {t}.gold_channel_weekly_revenue "
                  f"WHERE golden_channel_id = :g ORDER BY week_start",
        "lines": f"SELECT line_id, source_system, source_doc, doc_type, doc_date, iso_week, item_code, item_description, franchise, "
                 f"quantity, currency, amount_local, fx_rate_to_usd, amount_usd, source_customer_key FROM {t}.silver_revenue_line "
                 f"WHERE golden_channel_id = :g ORDER BY doc_date DESC",
        "xref": f"SELECT source_system, source_key, source_name, source_legal_entity, match_method, match_score, is_survivor, "
                f"xref_status FROM {t}.bronze_mdm_xref WHERE golden_channel_id = :g ORDER BY is_survivor DESC, source_system",
        "contracts": f"SELECT k.contract_id, k.contract_type, k.franchise_scope, k.start_date, k.end_date, k.auto_renew, "
                     f"k.contract_status, k.notice_period_days, datediff(k.end_date, sc.as_of_week_end) AS days_to_end "
                     f"FROM {t}.silver_channel_contract k LEFT JOIN {t}.gold_channel_scorecard sc ON sc.golden_channel_id = k.golden_channel_id "
                     f"WHERE k.golden_channel_id = :g ORDER BY k.end_date DESC",
        "compliance": f"SELECT case_id, case_type, severity, case_status, opened_date, target_close_date, owner_function, "
                      f"restricts_sales, summary FROM {t}.silver_compliance_case WHERE golden_channel_id = :g ORDER BY opened_date DESC",
    }
    with ThreadPoolExecutor(max_workers=6) as ex:
        futs = {k: ex.submit(r.query, q, {"g": gid}) for k, q in qs.items()}
        res = {k: f.result() for k, f in futs.items()}
    if not res["channel"]:
        return None
    c = res["channel"][0]
    return {
        "channel": {k: c.get(k) for k in ("golden_channel_id", "channel_name", "channel_type", "region", "sub_region", "country",
                                          "country_name", "lifecycle_status", "legal_status", "compliance_tier",
                                          "survivorship_source", "survivorship_rule", "data_steward", "record_version")},
        "weekly": res["weekly"], "lines": res["lines"],
        "xref": [{**x, "is_survivor": x.get("is_survivor") == "Y"} for x in res["xref"]],
        "contracts": res["contracts"],
        "compliance": [{**x, "redacted": False} for x in res["compliance"]],
        "watch_items": [],
    }
