"""Export the labelled synthetic fallback ``app/backend/data/snapshot.json`` from the REAL UC + Lakebase data.

    scripts/py.sh python scripts/export_snapshot.py

The app serves this file only when its live tiers fail, always as ``source = "synthetic"`` (amber pill). Run it
after a successful weekly job so the fallback mirrors the current digest.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))
os.environ.setdefault("UC12_PROFILE", "fevm-serverless-stable-bico5u")
os.environ.setdefault("UC12_WAREHOUSE_ID", "caa78c73ee203340")
os.environ.setdefault("UC12_JOB_ID", "91174378624542")

from backend.core import lakebase  # noqa: E402
from backend.core.config import get_settings  # noqa: E402
from backend.core.sqlrun import WarehouseRunner  # noqa: E402
from backend.domain import store, watch  # noqa: E402
from backend.domain.publish import load_config  # noqa: E402
from backend.routers import ops, platform  # noqa: E402


def main() -> None:
    s = get_settings()
    r = WarehouseRunner()
    t = s.fq
    out: dict = {"exported_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                 "note": "Labelled synthetic fallback exported from the live UC12 data; served only when live tiers fail."}
    out["current_digest"] = store.digest_lakebase(None)
    out["digest_list"] = store.digest_list_lakebase()
    pg = s.pg_schema
    with lakebase.connection() as conn:
        ids = [x["digest_id"] for x in lakebase.fetch_all(conn, f"SELECT digest_id FROM {pg}.digest")]
        out["digests"] = [store.digest_lakebase(i) for i in ids]
        _, rules, _ = load_config(conn)
        now = dt.datetime.now(dt.timezone.utc)
        out["watch_items"] = [watch.item_view(w, rules, now, False, False)
                              for w in lakebase.fetch_all(conn, f"SELECT * FROM {pg}.watch_item ORDER BY last_seen_at DESC")]
        msgs = lakebase.fetch_all(conn, f"SELECT * FROM {pg}.outbox ORDER BY created_at DESC LIMIT 60")
    out["outbox"] = [{k: store.iso(v) for k, v in m.items() if k != "payload"} for m in msgs]
    out["outbox_full"] = [{k: store.iso(v) for k, v in m.items()} for m in msgs if m["kind"] == "WEEKLY_DIGEST"][:4]
    ch = r.query(f"SELECT * FROM {t}.silver_channel")
    weekly = r.query(f"SELECT golden_channel_id, week_start, iso_week, net_usd, invoice_usd, credit_usd FROM {t}.gold_channel_weekly_revenue")
    lines = r.query(f"SELECT golden_channel_id, line_id, source_system, source_doc, doc_type, doc_date, iso_week, item_code, "
                    f"item_description, franchise, quantity, currency, amount_local, fx_rate_to_usd, amount_usd, source_customer_key "
                    f"FROM {t}.silver_revenue_line")
    xref = r.query(f"SELECT golden_channel_id, source_system, source_key, source_name, source_legal_entity, match_method, "
                   f"match_score, is_survivor, xref_status FROM {t}.bronze_mdm_xref")
    ctr = r.query(f"SELECT k.golden_channel_id, k.contract_id, k.contract_type, k.franchise_scope, k.start_date, k.end_date, "
                  f"k.auto_renew, k.contract_status, k.notice_period_days, datediff(k.end_date, sc.as_of_week_end) AS days_to_end "
                  f"FROM {t}.silver_channel_contract k LEFT JOIN {t}.gold_channel_scorecard sc USING (golden_channel_id)")
    cases = r.query(f"SELECT golden_channel_id, case_id, case_type, severity, case_status, opened_date, target_close_date, "
                    f"owner_function, restricts_sales, summary FROM {t}.silver_compliance_case")
    pick = lambda rows, g: [{k: v for k, v in x.items() if k != "golden_channel_id"} for x in rows if x["golden_channel_id"] == g]  # noqa: E731
    out["channels"] = {}
    for c in ch:
        g = c["golden_channel_id"]
        out["channels"][g] = {
            "channel": {k: c.get(k) for k in ("golden_channel_id", "channel_name", "channel_type", "region", "sub_region", "country",
                                              "country_name", "lifecycle_status", "legal_status", "compliance_tier",
                                              "survivorship_source", "survivorship_rule", "data_steward", "record_version")},
            "weekly": sorted(pick(weekly, g), key=lambda x: x["week_start"]),
            "lines": sorted(pick(lines, g), key=lambda x: x["doc_date"], reverse=True),
            "xref": [{**x, "is_survivor": x["is_survivor"] == "Y"} for x in pick(xref, g)],
            "contracts": pick(ctr, g), "compliance": [{**x, "redacted": False} for x in pick(cases, g)], "watch_items": []}
    from backend.core.identity import Viewer

    admin = Viewer(email="snapshot@export", role="ADMIN", is_admin=True)
    for key, fn in (("pipelines", lambda: ops.pipelines(admin)), ("alerting", lambda: ops.alerting(admin)),
                    ("data_model", lambda: platform.data_model(admin))):
        env = fn()
        out[key] = env["data"] if env["source"] != "synthetic" else None
    path = ROOT / "app" / "backend" / "data" / "snapshot.json"
    path.write_text(json.dumps(out, default=str, separators=(",", ":")))
    print(f"wrote {path} ({path.stat().st_size // 1024} KB): digests={len(out['digests'])} channels={len(out['channels'])} "
          f"watch={len(out['watch_items'])} outbox={len(out['outbox'])}")


if __name__ == "__main__":
    main()
