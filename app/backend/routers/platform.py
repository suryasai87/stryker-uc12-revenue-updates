"""Health, identity, "Where it runs" deep links and the ER data-model payload."""
from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor

from fastapi import APIRouter, Depends

from backend.core import lakebase
from backend.core.config import VERSION, get_settings, workspace_client, workspace_host
from backend.core.identity import Viewer, viewer
from backend.core.reader import read
from backend.core.sqlrun import WarehouseRunner
from backend.data import snapshot
from backend.domain import schema
from backend.pipeline.medallion import TABLE_SPECS

router = APIRouter(prefix="/api")
STATE = {"migrations": "pending"}


@router.get("/health")
def health() -> dict:
    s = get_settings()
    out = {"status": "ok", "version": VERSION, "app_name": s.app_name,
           "lakebase": {"ok": False, "latency_ms": None, "error": None, "schema": s.pg_schema, "migrations": STATE["migrations"]},
           "warehouse": {"ok": False, "latency_ms": None, "error": None},
           "genie": {"configured": bool(s.genie_space_id), "space_id": s.genie_space_id or None},
           "llm": {"endpoint": s.llm_endpoint}, "job": {"configured": bool(s.job_id), "job_id": s.job_id}}
    try:
        out["lakebase"].update(ok=True, latency_ms=round(lakebase.ping(), 1))
    except Exception as exc:  # noqa: BLE001
        out["lakebase"]["error"] = f"{type(exc).__name__}: {str(exc)[:160]}"
    try:
        out["warehouse"].update(ok=True, latency_ms=round(WarehouseRunner().ping(), 1))
    except Exception as exc:  # noqa: BLE001
        out["warehouse"]["error"] = f"{type(exc).__name__}: {str(exc)[:160]}"
    if not (out["lakebase"]["ok"] and out["warehouse"]["ok"]):
        out["status"] = "degraded"
    return out


@router.get("/me")
def me(v: Viewer = Depends(viewer)) -> dict:
    return read("me", ("lakebase", v.as_dict))


@router.get("/platform/resources")
def resources(v: Viewer = Depends(viewer)) -> dict:
    def build():
        s = get_settings()
        host = workspace_host()
        u = (lambda path: f"{host}{path}" if host else None)
        groups = []
        app_url = None
        try:
            app_url = workspace_client().apps.get(s.app_name).url
        except Exception:  # noqa: BLE001
            pass
        groups.append({"title": "Databricks App", "items": [
            {"label": "App", "value": s.app_name, "url": app_url or u(f"/apps/{s.app_name}")},
            {"label": "App settings", "value": "deployments · logs · resources", "url": u(f"/apps/{s.app_name}")}]})
        groups.append({"title": "Unity Catalog", "items": [
            {"label": "Schema (bronze · silver · gold)", "value": s.fq, "url": u(f"/explore/data/{s.catalog}/{s.schema}")},
            {"label": "Gold weekly update facts", "value": "gold_weekly_update_facts",
             "url": u(f"/explore/data/{s.catalog}/{s.schema}/gold_weekly_update_facts")}]})
        groups.append({"title": "Lakebase", "items": [
            {"label": "Project", "value": s.lakebase_project, "url": u(f"/lakebase/projects/{s.lakebase_project}")},
            {"label": "Branch · endpoint", "value": f"{s.lakebase_branch} · {s.lakebase_endpoint}", "url": None},
            {"label": "Database · schema", "value": f"{s.lakebase_database} · {s.pg_schema}", "url": None}]})
        jobs = [{"label": "Weekly update job", "value": f"{s.app_name}-weekly", "url": u(f"/jobs/{s.job_id}") if s.job_id else None}]
        groups.append({"title": "Pipelines & jobs", "items": jobs})
        if s.genie_space_id:
            groups.append({"title": "Genie & AI", "items": [
                {"label": "Genie space", "value": f"{s.app_name} · Channel revenue", "url": u(f"/genie/rooms/{s.genie_space_id}")},
                {"label": "Agent model", "value": s.llm_endpoint, "url": u(f"/ml/endpoints/{s.llm_endpoint}")}]})
        if s.warehouse_id:
            groups.append({"title": "Compute", "items": [
                {"label": "SQL warehouse", "value": s.warehouse_id, "url": u(f"/sql/warehouses/{s.warehouse_id}")},
                {"label": "Job compute", "value": "Serverless (environment 3)", "url": None}]})
        return {"groups": groups}
    return read("resources", ("live", build), empty={"groups": []})


# ───────────────────────────── ER data model

UC_ORDER = ["bronze_netsuite_subsidiary", "bronze_netsuite_customer", "bronze_netsuite_transaction",
            "bronze_netsuite_transactionline", "bronze_d365_custtable", "bronze_d365_custinvoicejour",
            "bronze_d365_custinvoicetrans", "bronze_mdm_channel_golden", "bronze_mdm_xref", "bronze_mdm_region_hierarchy",
            "bronze_mdm_contract", "bronze_mdm_compliance_case", "bronze_mdm_fx_rate", *TABLE_SPECS.keys()]

DOMAINS = [
    ("Oracle NetSuite (source)", "Subsidiaries, customers/partners, invoices and credit memos as extracted from NetSuite.",
     [t for t in UC_ORDER if t.startswith("bronze_netsuite")]),
    ("Dynamics 365 F&O (source)", "Customer accounts and customer invoice journal/lines exported by Synapse Link.",
     [t for t in UC_ORDER if t.startswith("bronze_d365")]),
    ("Global MDM box (source)", "Golden channels, crosswalk, region hierarchy, contracts, compliance cases and FX reference data.",
     [t for t in UC_ORDER if t.startswith("bronze_mdm")]),
    ("Conformed channels & revenue", "Golden channels and revenue lines resolved through the MDM crosswalk, in USD.",
     ["silver_channel", "silver_revenue_line", "silver_dq_exception"]),
    ("Contracts & compliance", "Conformed contract master and legal/compliance cases.",
     ["silver_channel_contract", "silver_compliance_case"]),
    ("Weekly update (gold)", "Weekly channel revenue, the channel scorecard, the four weekly-update facts and DQ results.",
     ["gold_channel_weekly_revenue", "gold_channel_scorecard", "gold_weekly_update_facts", "gold_dq_check_result"]),
    ("Digests & delivery", "Published digests, the Teams/email outbox and app-started job runs (Lakebase).",
     ["digest", "outbox", "job_run"]),
    ("Watch items & governance", "Tracked findings, their triage history, governed alert rules and digest settings (Lakebase).",
     ["watch_item", "watch_item_event", "alert_rule", "digest_setting", "rule_change"]),
    ("Access, chat & agent", "Role grants and audit, chat turns, agent runs and confirmed agent actions (Lakebase).",
     ["app_role_grant", "access_audit", "chat_message", "agent_run", "agent_action"]),
]

RELATIONSHIPS = [
    ("bronze_netsuite_transactionline.transaction", "bronze_netsuite_transaction.id", "line of"),
    ("bronze_netsuite_transaction.entity", "bronze_netsuite_customer.id", "billed customer"),
    ("bronze_netsuite_transaction.subsidiary", "bronze_netsuite_subsidiary.id", "billing subsidiary"),
    ("bronze_netsuite_customer.subsidiary", "bronze_netsuite_subsidiary.id", "primary subsidiary"),
    ("bronze_d365_custinvoicetrans.(INVOICEID,DATAAREAID)", "bronze_d365_custinvoicejour.(INVOICEID,DATAAREAID)", "line of"),
    ("bronze_d365_custinvoicejour.(INVOICEACCOUNT,DATAAREAID)", "bronze_d365_custtable.(ACCOUNTNUM,DATAAREAID)", "invoice account"),
    ("bronze_mdm_xref.golden_channel_id", "bronze_mdm_channel_golden.golden_channel_id", "crosswalk to golden"),
    ("bronze_mdm_channel_golden.country_iso2", "bronze_mdm_region_hierarchy.country_iso2", "region"),
    ("bronze_mdm_contract.golden_channel_id", "bronze_mdm_channel_golden.golden_channel_id", "contracted channel"),
    ("bronze_mdm_compliance_case.golden_channel_id", "bronze_mdm_channel_golden.golden_channel_id", "case on channel"),
    ("silver_channel.golden_channel_id", "bronze_mdm_channel_golden.golden_channel_id", "conformed from"),
    ("silver_revenue_line.golden_channel_id", "silver_channel.golden_channel_id", "revenue of"),
    ("silver_channel_contract.golden_channel_id", "silver_channel.golden_channel_id", "contract of"),
    ("silver_compliance_case.golden_channel_id", "silver_channel.golden_channel_id", "case of"),
    ("gold_channel_weekly_revenue.golden_channel_id", "silver_channel.golden_channel_id", "weekly revenue of"),
    ("gold_channel_scorecard.golden_channel_id", "silver_channel.golden_channel_id", "scorecard of"),
    ("gold_channel_scorecard.contract_id", "silver_channel_contract.contract_id", "contract in force"),
    ("gold_weekly_update_facts.golden_channel_id", "gold_channel_scorecard.golden_channel_id", "fact about"),
    ("watch_item.golden_channel_id", "gold_channel_scorecard.golden_channel_id", "tracked finding"),
    ("watch_item_event.item_id", "watch_item.item_id", "history of"),
    ("outbox.digest_id", "digest.digest_id", "delivers"),
    ("outbox.item_id", "watch_item.item_id", "alerts on"),
    ("job_run.digest_id", "digest.digest_id", "published"),
    ("agent_action.run_id", "agent_run.run_id", "confirmed proposal of"),
    ("agent_action.item_id", "watch_item.item_id", "applied to"),
]
PRIMARY_KEYS = {
    "bronze_netsuite_subsidiary": ["id"], "bronze_netsuite_customer": ["id"], "bronze_netsuite_transaction": ["id"],
    "bronze_netsuite_transactionline": ["transaction", "id"], "bronze_d365_custtable": ["ACCOUNTNUM", "DATAAREAID"],
    "bronze_d365_custinvoicejour": ["INVOICEID", "DATAAREAID"], "bronze_d365_custinvoicetrans": ["INVOICEID", "DATAAREAID", "LINENUM"],
    "bronze_mdm_channel_golden": ["golden_channel_id"], "bronze_mdm_xref": ["xref_id"], "bronze_mdm_region_hierarchy": ["country_iso2"],
    "bronze_mdm_contract": ["contract_id"], "bronze_mdm_compliance_case": ["case_id"], "bronze_mdm_fx_rate": ["currency_code", "rate_month"],
    "silver_channel": ["golden_channel_id"], "silver_channel_contract": ["contract_id"], "silver_compliance_case": ["case_id"],
    "silver_revenue_line": ["line_id"], "silver_dq_exception": ["exception_id"],
    "gold_channel_weekly_revenue": ["golden_channel_id", "week_start"], "gold_channel_scorecard": ["golden_channel_id"],
    "gold_weekly_update_facts": ["section", "region", "golden_channel_id"], "gold_dq_check_result": ["check_id"],
    "app_role_grant": ["email", "role"], "access_audit": ["audit_id"], "digest_setting": ["key"], "alert_rule": ["rule_id"],
    "rule_change": ["change_id"], "digest": ["digest_id"], "watch_item": ["item_id"], "watch_item_event": ["event_id"],
    "outbox": ["message_id"], "job_run": ["run_id"], "chat_message": ["message_id"], "agent_run": ["run_id"],
    "agent_action": ["action_id"],
}
ARCH_NODES = [
    {"id": "netsuite", "label": "Oracle NetSuite", "kind": "external", "sublabel": "SuiteQL · subsidiaries · customers · invoices · credit memos",
     "col": 0, "row": 0, "targets": [t for t in UC_ORDER if t.startswith("bronze_netsuite")],
     "summary": "ERP of the Americas and APAC subsidiaries (plus US export sales). Referenced, never written back.",
     "facts": [{"label": "App reads", "value": "Bronze extracts in Unity Catalog"}, {"label": "Write-back", "value": "No"}]},
    {"id": "d365", "label": "Microsoft Dynamics 365 F&O", "kind": "external", "sublabel": "Synapse Link · CustTable · CustInvoiceJour/Trans",
     "col": 0, "row": 1, "targets": [t for t in UC_ORDER if t.startswith("bronze_d365")],
     "summary": "ERP of the EEMEA legal entities and two acquired business units. Referenced, never written back.",
     "facts": [{"label": "App reads", "value": "Bronze extracts in Unity Catalog"}, {"label": "Write-back", "value": "No"}]},
    {"id": "mdm", "label": "Global MDM box", "kind": "external", "sublabel": "golden channels · crosswalk · hierarchy · contracts · compliance · FX",
     "col": 0, "row": 2, "targets": [t for t in UC_ORDER if t.startswith("bronze_mdm")],
     "summary": "Separate custom master-data hub: system of record for channel identity, contracts and legal status.",
     "facts": [{"label": "App reads", "value": "Bronze extracts in Unity Catalog"}, {"label": "Write-back", "value": "No"}]},
    {"id": "uc_bronze", "label": "Bronze", "kind": "uc", "lane": "bronze", "col": 1, "row": 0, "sublabel": "native field names"},
    {"id": "uc_silver", "label": "Silver", "kind": "uc", "lane": "silver", "col": 2, "row": 0, "sublabel": "MDM-conformed · USD"},
    {"id": "uc_gold", "label": "Gold", "kind": "uc", "lane": "gold", "col": 3, "row": 0, "sublabel": "weekly update facts"},
    {"id": "job", "label": "Weekly job", "kind": "app", "col": 3, "row": 1, "sublabel": "serverless · Mon 07:00 UTC (paused)"},
    {"id": "lakebase", "label": "Lakebase app schema", "kind": "lakebase", "lane": "lakebase_app", "col": 4, "row": 1,
     "sublabel": "digests · watch items · outbox · roles"},
    {"id": "genie", "label": "Genie space", "kind": "genie", "col": 4, "row": 0, "sublabel": "chat over gold"},
    {"id": "app", "label": "Revenue Updates app", "kind": "app", "col": 5, "row": 0, "sublabel": "Databricks App"},
    {"id": "teams", "label": "Microsoft Teams", "kind": "external", "col": 5, "row": 1, "sublabel": "Adaptive Cards via webhook (simulated)"},
]
ARCH_EDGES = [
    {"from": "netsuite", "to": "uc_bronze", "label": "extract (read in place)"}, {"from": "d365", "to": "uc_bronze", "label": "Synapse Link export"},
    {"from": "mdm", "to": "uc_bronze", "label": "golden + crosswalk extract"}, {"from": "uc_bronze", "to": "uc_silver", "label": "conform via MDM"},
    {"from": "uc_silver", "to": "uc_gold", "label": "rank · flag"}, {"from": "uc_gold", "to": "job", "label": "reads facts"},
    {"from": "job", "to": "lakebase", "label": "publishes digest"}, {"from": "lakebase", "to": "teams", "label": "outbox → Adaptive Card"},
    {"from": "uc_gold", "to": "genie", "label": "governed tables"}, {"from": "genie", "to": "app", "label": "chat answers"},
    {"from": "lakebase", "to": "app", "label": "digests · triage"}, {"from": "app", "to": "lakebase", "label": "governed writes"},
]


def _uc_tables() -> list[dict]:
    s = get_settings()
    w = workspace_client()

    def one(t):
        info = w.tables.get(f"{s.fq}.{t}")
        return {"name": t, "schema": s.schema, "layer": t.split("_")[0], "comment": info.comment or "",
                "full_name": info.full_name, "columns": [{"name": c.name, "type": (c.type_text or str(c.type_name or "")).lower(),
                                                          "comment": c.comment or "", "nullable": c.nullable} for c in (info.columns or [])]}
    with ThreadPoolExecutor(max_workers=8) as ex:
        tables = list(ex.map(one, UC_ORDER))
    try:
        from backend.routers.ops import _tables_info

        counts = {t["name"]: t["rows"] for t in _tables_info()}
    except Exception:  # noqa: BLE001
        counts = {}
    for t in tables:
        t["row_count"] = counts.get(t["name"])
    return tables


def _pg_tables() -> list[dict]:
    s = get_settings().pg_schema
    comments = {name: c for name, _, c in schema.TABLES}
    with lakebase.connection() as conn:
        cols = lakebase.fetch_all(conn, "SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns "
                                        "WHERE table_schema = %s ORDER BY table_name, ordinal_position", (s,))
        counts = {}
        for name in comments:
            try:
                counts[name] = lakebase.fetch_all(conn, f"SELECT count(*) AS n FROM {s}.{name}")[0]["n"]
            except Exception:  # noqa: BLE001
                counts[name] = None
    out = []
    for name, comment in comments.items():
        cs = [c for c in cols if c["table_name"] == name]
        out.append({"name": name, "schema": s, "layer": "lakebase_app", "comment": comment, "full_name": f"databricks_postgres.{s}.{name}",
                    "row_count": counts.get(name), "columns": [{"name": c["column_name"], "type": c["data_type"], "comment": "",
                                                                "nullable": c["is_nullable"] == "YES"} for c in cs]})
    return out


def data_model_payload(uc: list[dict], pg: list[dict]) -> dict:
    s = get_settings()
    dom_of = {t: d[0] for d in DOMAINS for t in d[2]}
    tables = []
    for t in uc + pg:
        tables.append({**t, "primary_key": PRIMARY_KEYS.get(t["name"], []), "domain": dom_of.get(t["name"], "")})
    prefix = lambda end: end if end.startswith(s.schema) else f"{s.schema}.{end}"  # noqa: E731
    return {
        "catalog": s.catalog,
        "schemas": [{"name": s.schema, "comment": "Unity Catalog bronze · silver · gold", "full_name": s.fq, "layer": "bronze"},
                    {"name": s.pg_schema, "comment": "Lakebase app schema (owned by the app service principal)",
                     "full_name": f"databricks_postgres.{s.pg_schema}", "layer": "lakebase_app"}],
        "tables": tables,
        "domains": [{"name": n, "description": d, "tables": [f"{s.schema}.{t}" for t in ts]} for n, d, ts in DOMAINS],
        "relationships": [{"from": prefix(a), "to": prefix(b), "label": lbl} for a, b, lbl in RELATIONSHIPS],
        "primary_keys": {f"{s.schema}.{k}": v for k, v in PRIMARY_KEYS.items()},
        "architecture": {"title": "Stryker UC12 · weekly channel revenue updates — data model", "boundary": "Databricks",
                         "nodes": ARCH_NODES, "edges": ARCH_EDGES},
    }


_dm_cache: dict = {"at": 0.0, "value": None}


@router.get("/data-model")
def data_model(v: Viewer = Depends(viewer)) -> dict:
    def live():
        if _dm_cache["value"] and time.time() - _dm_cache["at"] < 300:
            return _dm_cache["value"]
        with ThreadPoolExecutor(max_workers=2) as ex:
            fu, fp = ex.submit(_uc_tables), ex.submit(_pg_tables)
            uc = fu.result()
            try:
                pg = fp.result()
            except Exception:  # noqa: BLE001 — Lakebase down: the UC part still renders
                pg = []
        val = data_model_payload(uc, pg)
        _dm_cache.update(at=time.time(), value=val)
        return val
    return read("data-model", ("warehouse", live), synthetic=lambda: snapshot.get("data_model"))
