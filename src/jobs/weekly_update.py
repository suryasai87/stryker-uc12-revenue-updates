"""Weekly Division Head update — entry point of every task of the serverless job
``stryker-uc12-revenue-updates-weekly`` (and of the local bootstrap with ``--local``).

    validate_sources → build_silver → build_gold → publish_digest

Tasks share the job parameters (as_of_week, trigger, requested_by) and the job run id. Inside the job the SQL runs
through ``spark.sql`` on serverless compute; with ``--local`` the same statements run on the SQL warehouse and the
publish step connects to Lakebase as the CLI user. A task fails by raising (never ``sys.exit(0)``, which Databricks
reports as a failure).
"""
from __future__ import annotations

import argparse
import datetime as dt
import logging
import os
import sys


def _args(argv: list[str]) -> argparse.Namespace:
    ap = argparse.ArgumentParser()
    ap.add_argument("--task", required=True, choices=["validate_sources", "build_silver", "build_gold", "publish_digest", "all"])
    ap.add_argument("--root", default=None, help="bundle file root (${workspace.file_path}); default: repo root")
    ap.add_argument("--catalog", default="serverless_stable_bico5u_catalog")
    ap.add_argument("--schema", default="stryker_uc12_revenue_updates")
    ap.add_argument("--pg-schema", default="stryker_uc12_revenue_updates")
    ap.add_argument("--lakebase-project", default="stryker-demo")
    ap.add_argument("--lakebase-branch", default="production")
    ap.add_argument("--app-name", default="stryker-uc12-revenue-updates")
    ap.add_argument("--as-of-week", default="auto")
    ap.add_argument("--trigger", default="SCHEDULE")
    ap.add_argument("--requested-by", default="none")
    ap.add_argument("--run-id", default="none")
    ap.add_argument("--teams-webhook-secret", default="none", help="scope/key of a secret holding TEAMS_WEBHOOK_URL")
    ap.add_argument("--local", action="store_true", help="run on the SQL warehouse with the CLI profile")
    ap.add_argument("--profile", default="fevm-serverless-stable-bico5u")
    ap.add_argument("--warehouse", default="caa78c73ee203340")
    return ap.parse_args(argv)


def _bootstrap(a: argparse.Namespace) -> None:
    root = a.root or os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    app_dir = os.path.join(root, "app")
    if app_dir not in sys.path:
        sys.path.insert(0, app_dir)
    os.environ.update({"UC12_CATALOG": a.catalog, "UC12_SCHEMA": a.schema, "UC12_PG_SCHEMA": a.pg_schema,
                       "UC12_LAKEBASE_PROJECT": a.lakebase_project, "UC12_LAKEBASE_BRANCH": a.lakebase_branch,
                       "UC12_APP_NAME": a.app_name})
    if a.local:
        os.environ["UC12_PROFILE"] = a.profile
        os.environ["UC12_WAREHOUSE_ID"] = a.warehouse
    if a.teams_webhook_secret not in ("", "none"):
        try:
            from pyspark.dbutils import DBUtils  # type: ignore
            from pyspark.sql import SparkSession

            scope, key = a.teams_webhook_secret.split("/", 1)
            os.environ["TEAMS_WEBHOOK_URL"] = DBUtils(SparkSession.builder.getOrCreate()).secrets.get(scope, key)
        except Exception as exc:  # noqa: BLE001 — Teams stays SIMULATED, the digest still publishes
            logging.warning("Teams webhook secret unavailable (%s); cards will be SIMULATED", exc)


def _runner(a: argparse.Namespace):
    from backend.core.sqlrun import SparkRunner, WarehouseRunner

    if a.local:
        return WarehouseRunner()
    from pyspark.sql import SparkSession

    return SparkRunner(SparkSession.builder.getOrCreate())


def _app_url(app_name: str) -> str | None:
    from backend.core.config import workspace_client

    try:
        return (workspace_client().apps.get(app_name).url or "").rstrip("/") or None
    except Exception:  # noqa: BLE001 — cards are still valid without the deep links
        return None


def _run_url(run_id: int | None) -> str | None:
    from backend.core.config import workspace_host

    if not run_id:
        return None
    host = workspace_host()
    return f"{host}/#job/runs/{run_id}" if host else None


BRONZE = ["bronze_netsuite_subsidiary", "bronze_netsuite_customer", "bronze_netsuite_transaction",
          "bronze_netsuite_transactionline", "bronze_d365_custtable", "bronze_d365_custinvoicejour",
          "bronze_d365_custinvoicetrans", "bronze_mdm_channel_golden", "bronze_mdm_xref", "bronze_mdm_region_hierarchy",
          "bronze_mdm_contract", "bronze_mdm_compliance_case", "bronze_mdm_fx_rate"]


def main(argv: list[str] | None = None) -> None:
    a = _args(sys.argv[1:] if argv is None else argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    _bootstrap(a)
    from backend.domain import publish as pub
    from backend.pipeline import medallion

    log = logging.getLogger("uc12.job")
    fq = f"{a.catalog}.{a.schema}"
    r = _runner(a)
    tasks = ["validate_sources", "build_silver", "build_gold", "publish_digest"] if a.task == "all" else [a.task]
    run_id = int(a.run_id) if str(a.run_id).isdigit() else None
    for task in tasks:
        log.info("task %s (as_of_week=%s trigger=%s run_id=%s)", task, a.as_of_week, a.trigger, run_id)
        if task == "validate_sources":
            counts = {t: r.query(f"SELECT count(*) AS n FROM {fq}.{t}")[0]["n"] for t in BRONZE}
            empty = [t for t, n in counts.items() if not n]
            log.info("bronze row counts: %s", counts)
            if empty:
                raise RuntimeError(f"empty source extracts: {empty}")
        elif task == "build_silver":
            for stmt in medallion.silver_statements(fq):
                r.execute(stmt)
        elif task == "build_gold":
            settings, _rules, src = pub.load_config()
            as_of = pub.resolve_as_of(r, fq, a.as_of_week)
            p = pub.params_from(as_of, settings)
            log.info("gold for %s (%s) with %s settings %s", p.as_of, p.iso_week, src, settings)
            for stmt in medallion.gold_statements(fq, p) + medallion.dq_statements(fq, p):
                r.execute(stmt)
            failed = r.query(f"SELECT check_id, rule, failed_rows FROM {fq}.gold_dq_check_result WHERE status = 'FAIL'")
            if failed:
                raise RuntimeError(f"data-quality checks failed: {failed}")
        elif task == "publish_digest":
            settings, rules, src = pub.load_config()
            as_of = pub.resolve_as_of(r, fq, a.as_of_week)
            p = pub.params_from(as_of, settings)
            req = None if a.requested_by in ("", "none") else a.requested_by
            res = pub.publish(r, fq, p, run_id=run_id, run_url=_run_url(run_id), trigger=a.trigger.upper(),
                              requested_by=req, rules=rules, app_url=_app_url(a.app_name))
            log.info("published %s", res)
            print(f"DIGEST_PUBLISHED {res['digest_id']} {res['iso_week']} current={res['is_current']} "
                  f"messages={len(res['messages'])} card_bytes={res['card_bytes']}")


if __name__ == "__main__":
    main()
