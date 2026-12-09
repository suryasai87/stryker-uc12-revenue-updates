"""Offline fakes: gold rows shaped like the real tables, a scripted watch-item store, a viewer factory."""
from __future__ import annotations

import datetime as dt

from backend.core.identity import Viewer

REG = ["Americas", "EEMEA", "APAC"]


def scorecard(as_of="2026-12-06", n=22, shift=0):
    rows = []
    for ri, region in enumerate(REG):
        for k in range(1, n + 1):
            net = 3_000_000 * (0.8 ** (k - 1)) + shift * (k == 12) * 2_000_000
            rows.append({"as_of_week_end": as_of, "iso_week": "2026-W49", "golden_channel_id": f"GCH-{(ri + 1) * 1000 + k}",
                         "channel_name": f"{region} Channel {k:02d}", "channel_type": "Distributor", "region": region,
                         "sub_region": "X", "country": "US", "country_name": "United States", "lifecycle_status": "ACTIVE",
                         "is_active": True, "legal_status_asof": "CLEAR", "net_usd": net, "invoice_usd": net, "credit_usd": 0.0,
                         "week_net_usd": 1000.0, "line_count": 1, "source_systems": "D365,NETSUITE" if k == 1 else "NETSUITE",
                         "rank_in_region": None, "selling_channels_in_region": n})
    for region in REG:
        rs = sorted([r for r in rows if r["region"] == region], key=lambda r: -r["net_usd"])
        for i, r in enumerate(rs, 1):
            r["rank_in_region"] = i
    return rows


def facts_from(score, top_n=10, bottom_n=10, extra=()):
    out = []
    for region in REG:
        rs = sorted([r for r in score if r["region"] == region], key=lambda r: r["rank_in_region"])
        for r in rs[:top_n]:
            out.append({**r, "section": "TOP", "flag": None, "detail": f"#{r['rank_in_region']}"})
        rest = sorted(rs[top_n:], key=lambda r: r["net_usd"])[:bottom_n]
        for r in rest:
            out.append({**r, "section": "BOTTOM", "flag": None, "detail": "bottom"})
    out.extend(extra)
    return out


def tracked(section, flag, gid="GCH-1099", region="Americas", net=-50_000.0, **kw):
    base = {"section": section, "flag": flag, "region": region, "sub_region": "X", "country": "US", "country_name": "United States",
            "golden_channel_id": gid, "channel_name": f"Tracked {gid}", "channel_type": "Dealer", "rank_in_region": None,
            "net_usd": net, "week_net_usd": 0.0, "invoice_usd": 10_000.0, "credit_usd": 60_000.0, "source_systems": "NETSUITE",
            "contract_id": None, "contract_type": None, "contract_end_date": None, "days_to_end": None, "auto_renew": None,
            "contract_status": None, "open_case_count": None, "max_case_severity": None, "case_types": None,
            "restricts_sales": None, "legal_status_asof": "CLEAR", "blocked_invoiced_usd": 0.0, "detail": "detail text"}
    base.update(kw)
    return base


def viewer(role="ADMIN", region=None, email="admin.user@example.com"):
    return Viewer(email=email, real_roles=[{"role": role, "region": region}], is_admin=role == "ADMIN", role=role, region=region)


NOW = dt.datetime(2026, 12, 9, 12, 0, tzinfo=dt.timezone.utc)
