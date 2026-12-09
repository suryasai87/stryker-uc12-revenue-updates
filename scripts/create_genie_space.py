"""Create or update the Genie space ``stryker-uc12-revenue-updates · Channel revenue`` over the UC12 gold tables.

    scripts/py.sh python scripts/create_genie_space.py [--profile P]

Idempotent: finds the space by title and PATCHes it, else creates it. Every example SQL is executed on the
warehouse first (a failing example would teach Genie wrong columns). Prints the space id (used as the bundle
variable ``genie_space_id``).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))

TITLE = "stryker-uc12-revenue-updates · Channel revenue"
DESCRIPTION = ("Weekly channel revenue for the Stryker Division Head: NetSuite + Dynamics 365 revenue conformed through the "
               "Global MDM box (golden channels, region hierarchy, contracts, compliance). Ask about top/bottom channels by "
               "region, weekly trends, zero or negative sales, expiring contracts and channels with compliance issues.")
TABLES = ["gold_channel_scorecard", "gold_weekly_update_facts", "gold_channel_weekly_revenue", "silver_revenue_line",
          "silver_channel", "silver_channel_contract"]
INSTRUCTIONS = [
    "Revenue means NET revenue in USD: invoices minus credit memos (silver_revenue_line.amount_usd; net_usd in the gold tables).",
    "Rolling revenue = the 13-week window ending gold_channel_scorecard.as_of_week_end (the latest weekly update). 'This quarter', 'rolling' or 'latest' revenue per channel = gold_channel_scorecard.net_usd.",
    "Regions are exactly Americas, EEMEA and APAC (column region); sub-regions are in sub_region; countries are ISO alpha-2 codes in country.",
    "Top N selling channels in a region: gold_channel_scorecard WHERE region = <region> AND rank_in_region <= N ORDER BY rank_in_region (rank only covers channels with positive net revenue).",
    "Bottom selling channels: use gold_weekly_update_facts WHERE section = 'BOTTOM' (lowest positive net revenue outside the top 10 of the region).",
    "An active channel has is_active = true (MDM lifecycle ACTIVE). Active channels with zero or negative sales: gold_weekly_update_facts WHERE section = 'ZERO_NEGATIVE' (flag ZERO or NEGATIVE).",
    "Expiring contracts: gold_weekly_update_facts WHERE section = 'CONTRACT' (flag EXPIRING = ends within 90 days of the as-of date, EXPIRED_SELLING = invoicing after the last contract expired).",
    "Legal or compliance issues: gold_weekly_update_facts WHERE section = 'COMPLIANCE' (flag OPEN_CASE, LEGAL_REVIEW or MDM_BLOCK_NOT_IN_ERP). Never invent case details; report severity and counts.",
    "Weekly trends: gold_channel_weekly_revenue (one row per golden channel and ISO week; week_start is a Monday).",
    "source_systems lists the ERPs (NETSUITE, D365) holding a customer record for the channel; 'D365,NETSUITE' means duplicates across ERPs were consolidated by the MDM crosswalk.",
    "Always show money in USD and round to whole dollars.",
]


def examples(fq: str) -> list[tuple[str, str]]:
    return [
        ("Who are the top 10 selling channels in APAC by rolling net revenue?",
         f"SELECT rank_in_region, channel_name, channel_type, country, ROUND(net_usd, 0) AS net_usd FROM {fq}.gold_channel_scorecard "
         f"WHERE region = 'APAC' AND rank_in_region <= 10 ORDER BY rank_in_region"),
        ("Show weekly net revenue by region for the last 8 weeks",
         f"SELECT week_start, region, ROUND(SUM(net_usd), 0) AS net_usd FROM {fq}.gold_channel_weekly_revenue "
         f"WHERE week_start >= (SELECT date_sub(max(as_of_week_end), 55) FROM {fq}.gold_channel_scorecard) "
         f"GROUP BY week_start, region ORDER BY week_start, region"),
        ("Which active channels had zero or negative sales and why?",
         f"SELECT region, channel_name, flag, ROUND(net_usd, 0) AS net_usd, ROUND(invoice_usd, 0) AS invoice_usd, "
         f"ROUND(credit_usd, 0) AS credit_usd, detail FROM {fq}.gold_weekly_update_facts WHERE section = 'ZERO_NEGATIVE' ORDER BY net_usd"),
        ("Which contracts expire in the next 90 days and how much revenue do those channels bring?",
         f"SELECT region, channel_name, contract_id, contract_type, contract_end_date, days_to_end, auto_renew, ROUND(net_usd, 0) AS net_usd "
         f"FROM {fq}.gold_weekly_update_facts WHERE section = 'CONTRACT' ORDER BY days_to_end"),
        ("Which channels with open compliance issues sold the most this quarter?",
         f"SELECT region, channel_name, flag, max_case_severity, open_case_count, ROUND(net_usd, 0) AS net_usd "
         f"FROM {fq}.gold_weekly_update_facts WHERE section = 'COMPLIANCE' ORDER BY net_usd DESC"),
        ("Compare NetSuite and Dynamics 365 revenue for consolidated channels",
         f"SELECT c.channel_name, c.region, l.source_system, ROUND(SUM(l.amount_usd), 0) AS net_usd FROM {fq}.silver_revenue_line l "
         f"JOIN {fq}.silver_channel c ON c.golden_channel_id = l.golden_channel_id WHERE c.source_systems = 'D365,NETSUITE' "
         f"GROUP BY c.channel_name, c.region, l.source_system ORDER BY c.channel_name, l.source_system"),
    ]


def hid(s: str) -> str:
    return hashlib.md5(s.encode()).hexdigest()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", default="fevm-serverless-stable-bico5u")
    ap.add_argument("--catalog", default="serverless_stable_bico5u_catalog")
    ap.add_argument("--schema", default="stryker_uc12_revenue_updates")
    ap.add_argument("--warehouse", default="caa78c73ee203340")
    a = ap.parse_args()
    os.environ["UC12_PROFILE"] = a.profile
    os.environ["UC12_WAREHOUSE_ID"] = a.warehouse
    from backend.core.config import workspace_client
    from backend.core.sqlrun import WarehouseRunner

    fq = f"{a.catalog}.{a.schema}"
    r = WarehouseRunner()
    ex = examples(fq)
    for q, sql in ex:
        n = len(r.query(sql))
        if n == 0:
            raise SystemExit(f"example returns no rows: {q}")
        print(f"verified ({n} rows): {q}")
    space = {
        "version": 2,
        "config": {"sample_questions": sorted([{"id": hid("sq" + q), "question": [q]} for q, _ in ex], key=lambda x: x["id"])},
        "data_sources": {"tables": sorted([{"identifier": f"{fq}.{t}"} for t in TABLES], key=lambda x: x["identifier"])},
        "instructions": {
            "text_instructions": [{"id": hid("instructions-v1"), "content": [line + "\n" for line in INSTRUCTIONS]}],
            "example_question_sqls": sorted([{"id": hid("ex" + q), "question": [q], "sql": [sql]} for q, sql in ex],
                                            key=lambda x: x["id"]),
        },
    }
    w = workspace_client()
    existing = None
    token = None
    while True:
        res = w.api_client.do("GET", "/api/2.0/genie/spaces", query={"page_token": token} if token else None) or {}
        for sp in res.get("spaces", []) or []:
            if sp.get("title") == TITLE:
                existing = sp
        token = res.get("next_page_token")
        if not token or existing:
            break
    body = {"title": TITLE, "description": DESCRIPTION, "warehouse_id": a.warehouse, "serialized_space": json.dumps(space)}
    if existing:
        sid = existing.get("space_id") or existing.get("id")
        w.api_client.do("PATCH", f"/api/2.0/genie/spaces/{sid}", body=body)
        print(f"updated Genie space {sid}")
    else:
        res = w.api_client.do("POST", "/api/2.0/genie/spaces", body=body)
        sid = res.get("space_id") or res.get("id")
        print(f"created Genie space {sid}")
    print(f"GENIE_SPACE_ID={sid}")


if __name__ == "__main__":
    main()
