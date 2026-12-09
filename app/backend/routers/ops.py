"""Mapping docs, Pipelines (job runs + Run now), Alerting (rules, settings, Teams outbox)."""
from __future__ import annotations

import csv
import datetime as dt
import io
import time
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

import yaml
from fastapi import APIRouter, Depends
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel, ConfigDict

from backend.core import lakebase
from backend.core.config import get_settings, workspace_client, workspace_host
from backend.core.errors import BadRequest, Conflict, Forbidden, NotFound, StoreUnavailable
from backend.core.identity import Viewer, viewer
from backend.core.reader import read
from backend.core.sqlrun import WarehouseRunner
from backend.data import snapshot
from backend.domain import cards, notify, rules as rules_mod, store
from backend.pipeline.medallion import TABLE_SPECS

router = APIRouter(prefix="/api")
MAPPING = Path(__file__).resolve().parents[1] / "model" / "mapping.yml"
UC_TABLES = ["bronze_netsuite_subsidiary", "bronze_netsuite_customer", "bronze_netsuite_transaction",
             "bronze_netsuite_transactionline", "bronze_d365_custtable", "bronze_d365_custinvoicejour",
             "bronze_d365_custinvoicetrans", "bronze_mdm_channel_golden", "bronze_mdm_xref", "bronze_mdm_region_hierarchy",
             "bronze_mdm_contract", "bronze_mdm_compliance_case", "bronze_mdm_fx_rate", *TABLE_SPECS.keys()]


# ───────────────────────────── mapping docs

@lru_cache(maxsize=1)
def mapping_doc() -> dict:
    return yaml.safe_load(MAPPING.read_text())


_validation: dict = {"at": 0.0, "value": None}


def _validate_targets(rows: list[dict]) -> dict:
    if _validation["value"] and time.time() - _validation["at"] < 600:
        return _validation["value"]
    s = get_settings()
    w = workspace_client()
    tables = sorted({r["target_table"] for r in rows} | {r["bronze_table"] for r in rows})

    def cols(t):
        try:
            info = w.tables.get(f"{s.fq}.{t}")
            return t, {c.name for c in (info.columns or [])}
        except Exception:  # noqa: BLE001
            return t, None
    with ThreadPoolExecutor(max_workers=8) as ex:
        live = dict(ex.map(cols, tables))
    missing = []
    for r in rows:
        for t, c in ((r["bronze_table"], r["bronze_column"]), (r["target_table"], r["target_column"])):
            have = live.get(t)
            if have is None or c not in have:
                missing.append(f"{t}.{c}")
    val = {"checked": len(rows) * 2, "missing": sorted(set(missing))}
    _validation.update(at=time.time(), value=val)
    return val


@router.get("/mapping")
def mapping(v: Viewer = Depends(viewer)) -> dict:
    def live():
        doc = mapping_doc()
        try:
            val = _validate_targets(doc["rows"])
        except Exception:  # noqa: BLE001
            val = None
        return {"systems": doc["systems"], "rows": doc["rows"], "validated": val}
    return read("mapping", ("warehouse", live), synthetic=lambda: {**mapping_doc(), "validated": None})


MAP_COLS = ["mapping_id", "source_system", "source_table", "source_field", "source_type", "bronze_table", "bronze_column",
            "target_layer", "target_table", "target_column", "target_type", "transformation", "dq_check"]


@router.get("/mapping/export.csv")
def mapping_csv() -> Response:
    buf = io.StringIO()
    wr = csv.DictWriter(buf, fieldnames=MAP_COLS, extrasaction="ignore")
    wr.writeheader()
    for r in mapping_doc()["rows"]:
        wr.writerow(r)
    return Response(buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": "attachment; filename=stryker-uc12-source-to-target-mapping.csv"})


@router.get("/mapping/export.md")
def mapping_md() -> PlainTextResponse:
    doc = mapping_doc()
    lines = ["# Source-to-target mapping — Stryker UC12 weekly channel revenue updates", "",
             "Oracle NetSuite + Microsoft Dynamics 365 F&O revenue, conformed through the Global MDM box into Unity Catalog "
             f"`{get_settings().fq}` (bronze → silver → gold).", "", "## Source systems", "",
             "| System | Role | Extraction | Objects | Cadence |", "|---|---|---|---|---|"]
    for sy in doc["systems"]:
        lines.append(f"| {sy['name']} | {sy['role']} | {sy['extraction']} | {', '.join(sy['objects'])} | {sy['cadence']} |")
    lines += ["", "## Field mapping", "",
              "| ID | Source | Source field (type) | Bronze | Target | Transformation | DQ check |", "|---|---|---|---|---|---|---|"]
    esc = lambda t: str(t).replace("|", "\\|")  # noqa: E731
    for r in doc["rows"]:
        lines.append(f"| {r['mapping_id']} | {r['source_system']} · {r['source_table']} | `{r['source_field']}` ({r['source_type']}) | "
                     f"{r['bronze_table']}.{r['bronze_column']} | {r['target_layer']}: {r['target_table']}.{r['target_column']} "
                     f"({r['target_type']}) | {esc(r['transformation'])} | {esc(r['dq_check'])} |")
    return PlainTextResponse("\n".join(lines) + "\n", media_type="text/markdown",
                             headers={"Content-Disposition": "attachment; filename=stryker-uc12-source-to-target-mapping.md"})


# ───────────────────────────── pipelines

def _job_id() -> int:
    jid = get_settings().job_id
    if not jid:
        raise LookupError("UC12_JOB_ID is not configured")
    return jid


def _ts(ms) -> str | None:
    return dt.datetime.fromtimestamp(ms / 1000, tz=dt.timezone.utc).isoformat() if ms else None


def _trigger_label(param: str | None, jobs_trigger: str | None) -> str:
    """The business trigger passed as a job parameter (APP_RUN_NOW / BACKFILL / SCHEDULE) wins over the Jobs API
    trigger (ONE_TIME / PERIODIC); a scheduled run keeps the default parameter SCHEDULE."""
    p = (param or "").upper()
    if jobs_trigger == "PERIODIC" or p == "SCHEDULE":
        return "PERIODIC"
    if p == "APP_RUN_NOW":
        return "ONE_TIME"
    return p or jobs_trigger or "ONE_TIME"


def _run_view(run, known: dict[int, dict]) -> dict:
    st = run.state
    params = {p.name: p.value for p in (getattr(run, "job_parameters", None) or [])}
    rid = run.run_id
    k = known.get(rid, {})
    dur = None
    if run.start_time and run.end_time:
        dur = round((run.end_time - run.start_time) / 1000)
    elif run.start_time:
        dur = round(time.time() - run.start_time / 1000)
    tasks = []
    for t in (run.tasks or []):
        ts = t.state
        tdur = round((t.end_time - t.start_time) / 1000) if (t.start_time and t.end_time) else None
        tasks.append({"task_key": t.task_key, "state": getattr(getattr(ts, "life_cycle_state", None), "value", None) or "PENDING",
                      "result_state": getattr(getattr(ts, "result_state", None), "value", None),
                      "start_time": _ts(t.start_time), "duration_s": tdur})
    tasks.sort(key=lambda t: (t["start_time"] is None, t["start_time"] or "", t["task_key"]))
    host = workspace_host()
    return {"run_id": rid, "state": getattr(getattr(st, "life_cycle_state", None), "value", None) or "PENDING",
            "result_state": getattr(getattr(st, "result_state", None), "value", None),
            "trigger": _trigger_label(params.get("trigger"), getattr(getattr(run, "trigger", None), "value", None)),
            "as_of_week": params.get("as_of_week"), "requested_by": k.get("requested_by") or (
                params.get("requested_by") if params.get("requested_by") not in (None, "none") else None),
            "start_time": _ts(run.start_time), "end_time": _ts(run.end_time), "duration_s": dur,
            "url": run.run_page_url or (f"{host}/jobs/{run.job_id}/runs/{rid}" if host else None),
            "digest_id": k.get("digest_id"), "tasks": tasks, "trigger_param": params.get("trigger")}


def _known_runs() -> dict[int, dict]:
    try:
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT coalesce(r.run_id, d.run_id) AS run_id, r.requested_by, "
                                            f"coalesce(r.digest_id, d.digest_id) AS digest_id "
                                            f"FROM {s}.job_run r FULL OUTER JOIN {s}.digest d ON d.run_id = r.run_id")
            return {int(r["run_id"]): r for r in rows if r["run_id"] is not None}
    except Exception:  # noqa: BLE001
        return {}


_table_counts: dict = {"at": 0.0, "value": None}


def _tables_info() -> list[dict]:
    if _table_counts["value"] and time.time() - _table_counts["at"] < 120:
        return _table_counts["value"]
    s = get_settings()
    sql = " UNION ALL ".join(f"SELECT '{t}' AS name, count(*) AS n FROM {s.fq}.{t}" for t in UC_TABLES)
    counts = {r["name"]: r["n"] for r in WarehouseRunner().query(sql)}
    comments = {name: spec[0] for name, spec in TABLE_SPECS.items()}
    val = [{"name": t, "layer": t.split("_")[0], "rows": counts.get(t), "comment": comments.get(t, "")} for t in UC_TABLES]
    _table_counts.update(at=time.time(), value=val)
    return val


def _topo(tasks) -> list:
    """Tasks in DAG order (dependencies first; ties by key)."""
    deps = {t.task_key: [d.task_key for d in (t.depends_on or [])] for t in tasks}
    depth: dict[str, int] = {}

    def d(k, seen=()):
        if k not in depth:
            depth[k] = 0 if not deps.get(k) or k in seen else 1 + max(d(x, seen + (k,)) for x in deps[k])
        return depth[k]
    return sorted(tasks, key=lambda t: (d(t.task_key), t.task_key))


def _job_def(job) -> dict:
    st = job.settings
    host = workspace_host()
    sched = st.schedule
    return {"job_id": job.job_id, "name": st.name, "url": f"{host}/jobs/{job.job_id}" if host else None,
            "schedule": {"cron": sched.quartz_cron_expression, "timezone": sched.timezone_id,
                         "pause_status": getattr(sched.pause_status, "value", str(sched.pause_status)),
                         "description": "Every Monday 07:00 UTC (paused in this demo workspace — use Run now)"} if sched else None,
            "tasks": [{"task_key": t.task_key, "depends_on": [d.task_key for d in (t.depends_on or [])],
                       "description": t.description or "", "kind": "spark_python_task (serverless)"} for t in _topo(st.tasks or [])],
            "compute": "Serverless jobs compute (environment version 3)"}


@router.get("/pipelines")
def pipelines(v: Viewer = Depends(viewer)) -> dict:
    def live():
        w = workspace_client()
        jid = _job_id()
        with ThreadPoolExecutor(max_workers=4) as ex:
            fj = ex.submit(w.jobs.get, jid)
            fr = ex.submit(lambda: list(w.jobs.list_runs(job_id=jid, limit=15, expand_tasks=True)))
            fk = ex.submit(_known_runs)
            fd = ex.submit(lambda: WarehouseRunner().query(f"SELECT check_id, layer, table_name, rule, status, failed_rows, detail "
                                                           f"FROM {get_settings().fq}.gold_dq_check_result ORDER BY check_id"))
            ft = ex.submit(_tables_info)
            job, runs, known = fj.result(), fr.result(), fk.result()
            try:
                dq = fd.result()
            except Exception:  # noqa: BLE001
                dq = []
            try:
                tables = ft.result()
            except Exception:  # noqa: BLE001
                tables = []
        return {"job": _job_def(job), "runs": [_run_view(r, known) for r in runs[:15]], "dq_checks": dq, "tables": tables}
    return read("pipelines", ("live", live), synthetic=lambda: snapshot.get("pipelines"))


class RunIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    as_of_week: str | None = "auto"


@router.post("/pipelines/run")
def run_now(body: RunIn, v: Viewer = Depends(viewer)) -> dict:
    if not v.permissions["run_job"]:
        raise Forbidden(f"the {v.role} view cannot run the weekly job")
    as_of = (body.as_of_week or "auto").strip().lower()
    if as_of != "auto":
        try:
            d = dt.date.fromisoformat(as_of)
        except ValueError as exc:
            raise BadRequest("as_of_week must be 'auto' or a YYYY-MM-DD Sunday") from exc
        if d.weekday() != 6:
            raise BadRequest(f"{d} is not a Sunday (week end)")
    try:
        jid = _job_id()
    except LookupError as exc:
        raise StoreUnavailable(str(exc), code="not_configured") from exc
    w = workspace_client()
    try:
        active = list(w.jobs.list_runs(job_id=jid, active_only=True, limit=5))
    except Exception as exc:  # noqa: BLE001
        raise StoreUnavailable(f"Jobs API unavailable: {exc}") from exc
    if active:
        raise Conflict(f"run {active[0].run_id} of the weekly job is already active — wait for it to finish", code="conflict")
    resp = w.jobs.run_now(job_id=jid, job_parameters={"as_of_week": as_of, "trigger": "APP_RUN_NOW", "requested_by": v.email})
    rid = resp.run_id
    try:
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            conn.execute(f"INSERT INTO {s}.job_run (run_id, job_id, requested_by, as_of_param, state) VALUES (%s,%s,%s,%s,'PENDING') "
                         f"ON CONFLICT (run_id) DO NOTHING", (rid, jid, v.email, as_of))
    except Exception:  # noqa: BLE001 — the run started; the requester is still recorded in the job parameters
        pass
    run = w.jobs.get_run(rid)
    return {"run": _run_view(run, {rid: {"requested_by": v.email}})}


@router.get("/pipelines/runs/{run_id}")
def run_status(run_id: int, v: Viewer = Depends(viewer)) -> dict:
    def live():
        run = workspace_client().jobs.get_run(run_id)
        if run.job_id != _job_id():
            raise LookupError("run does not belong to the weekly job")
        view = _run_view(run, _known_runs())
        try:
            s = get_settings().pg_schema
            with lakebase.connection() as conn:
                conn.execute(f"UPDATE {s}.job_run SET state = %s, result_state = %s, finished_at = %s, run_url = %s WHERE run_id = %s",
                             (view["state"], view["result_state"], view["end_time"], view["url"], run_id))
        except Exception:  # noqa: BLE001
            pass
        return view
    return read("pipelines.run", ("live", live))


# ───────────────────────────── alerting

def _rules_rows(conn) -> list[dict]:
    s = get_settings().pg_schema
    return [store.row_iso({**r, "threshold_value": float(r["threshold_value"]) if r["threshold_value"] is not None else None})
            for r in lakebase.fetch_all(conn, f"SELECT * FROM {s}.alert_rule ORDER BY section, rule_id")]


def _settings_rows(conn) -> list[dict]:
    s = get_settings().pg_schema
    return [store.row_iso(r) for r in lakebase.fetch_all(conn, f"SELECT * FROM {s}.digest_setting ORDER BY key")]


ESCALATION_MATRIX = [
    {"level": 0, "target": "Watch item created (NEW)", "when": "The weekly job finds the condition; CRITICAL/HIGH rules also send an immediate Teams alert"},
    {"level": 1, "target": "Regional Lead / Regional Compliance Lead", "when": "Not acknowledged within 1 × the rule's SLA (CRITICAL 24 h, HIGH 48–72 h)"},
    {"level": 2, "target": "Division Head", "when": "Not acknowledged within 2 × SLA"},
    {"level": 3, "target": "Chief Compliance Officer (compliance items only)", "when": "Not acknowledged within 3 × SLA"},
]


@router.get("/alerting")
def alerting(v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rules = _rules_rows(conn)
            settings = _settings_rows(conn)
            sample = lakebase.fetch_all(conn, f"SELECT payload FROM {s}.outbox WHERE kind = 'WEEKLY_DIGEST' AND channel = 'teams' "
                                              f"ORDER BY created_at DESC LIMIT 1")
        card = ((sample[0]["payload"].get("attachments") or [{}])[0].get("content")) if sample else None
        return {"rules": rules, "settings": settings, "adapters": notify.adapters_status(),
                "card_schema": {"version": "1.5", "elements": cards.CARD_ELEMENTS, "sample": card},
                "escalation_matrix": ESCALATION_MATRIX}
    return read("alerting", ("lakebase", live), synthetic=lambda: snapshot.get("alerting"))


class RuleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool | None = None
    threshold_value: float | None = None
    severity: str | None = None
    ack_sla_hours: int | None = None
    reason: str = ""
    expected_version: int | None = None


def _require_edit(v: Viewer, reason: str) -> str:
    if not v.permissions["edit_rules"]:
        raise Forbidden(f"the {v.role} view cannot change alert rules or digest settings")
    reason = (reason or "").strip()
    if len(reason) < 5:
        raise BadRequest("a reason (at least 5 characters) is required for every rule change", code="reason_required")
    return reason


@router.put("/alerting/rules/{rule_id}")
def update_rule(rule_id: str, body: RuleIn, v: Viewer = Depends(viewer)) -> dict:
    from psycopg.types.json import Jsonb

    reason = _require_edit(v, body.reason)
    if body.severity is not None and body.severity not in rules_mod.SEVERITY_ORDER:
        raise BadRequest(f"severity must be one of {list(rules_mod.SEVERITY_ORDER)}")
    if body.ack_sla_hours is not None and not 1 <= body.ack_sla_hours <= 720:
        raise BadRequest("ack_sla_hours must be 1–720")
    if body.threshold_value is not None and not 0 <= body.threshold_value <= 100_000_000:
        raise BadRequest("threshold_value must be between 0 and 100,000,000")
    s = get_settings().pg_schema
    with lakebase.connection() as conn:
        with conn.transaction():
            rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.alert_rule WHERE rule_id = %s FOR UPDATE", (rule_id,))
            if not rows:
                raise NotFound(f"rule {rule_id} not found")
            old = rows[0]
            if body.expected_version is not None and body.expected_version != old["version"]:
                raise Conflict(f"rule changed since you loaded it (version {old['version']}) — refresh", code="stale")
            changes = {k: getattr(body, k) for k in ("enabled", "threshold_value", "severity", "ack_sla_hours")
                       if getattr(body, k) is not None and getattr(body, k) != (float(old[k]) if k == "threshold_value" and old[k] is not None else old[k])}
            if not changes:
                raise BadRequest("nothing to change")
            sets = ", ".join(f"{k} = %s" for k in changes)
            conn.execute(f"UPDATE {s}.alert_rule SET {sets}, version = version + 1, updated_by = %s, updated_at = now() "
                         f"WHERE rule_id = %s", (*changes.values(), v.email, rule_id))
            conn.execute(f"INSERT INTO {s}.rule_change (change_id, actor, target, key, old_value, new_value, reason) "
                         f"VALUES (%s, %s, 'rule', %s, %s, %s, %s)",
                         (notify.new_id("chg"), v.email, rule_id,
                          Jsonb({k: (float(old[k]) if k == "threshold_value" and old[k] is not None else old[k]) for k in changes}),
                          Jsonb(changes), reason))
            new = _rules_rows(conn)
    return {"rule": next(r for r in new if r["rule_id"] == rule_id)}


class SettingIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    value: int
    reason: str = ""
    expected_version: int | None = None


@router.put("/alerting/settings/{key}")
def update_setting(key: str, body: SettingIn, v: Viewer = Depends(viewer)) -> dict:
    from psycopg.types.json import Jsonb

    reason = _require_edit(v, body.reason)
    s = get_settings().pg_schema
    with lakebase.connection() as conn:
        with conn.transaction():
            rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.digest_setting WHERE key = %s FOR UPDATE", (key,))
            if not rows:
                raise NotFound(f"setting {key} not found")
            old = rows[0]
            if not old["min_value"] <= body.value <= old["max_value"]:
                raise BadRequest(f"{key} must be between {old['min_value']} and {old['max_value']}")
            if body.expected_version is not None and body.expected_version != old["version"]:
                raise Conflict(f"setting changed since you loaded it (version {old['version']}) — refresh", code="stale")
            if body.value == old["value"]:
                raise BadRequest("nothing to change")
            conn.execute(f"UPDATE {s}.digest_setting SET value = %s, version = version + 1, updated_by = %s, updated_at = now() "
                         f"WHERE key = %s", (body.value, v.email, key))
            conn.execute(f"INSERT INTO {s}.rule_change (change_id, actor, target, key, old_value, new_value, reason) "
                         f"VALUES (%s, %s, 'setting', %s, %s, %s, %s)",
                         (notify.new_id("chg"), v.email, key, Jsonb(old["value"]), Jsonb(body.value), reason))
            new = _settings_rows(conn)
    return {"setting": next(r for r in new if r["key"] == key)}


@router.get("/alerting/history")
def rule_history(v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            return [store.row_iso(r) for r in lakebase.fetch_all(conn, f"SELECT * FROM {s}.rule_change ORDER BY at DESC LIMIT 100")]
    return read("alerting.history", ("lakebase", live), empty=[])


# ───────────────────────────── outbox

def _outbox_visible(r: dict, v: Viewer) -> bool:
    t = (r.get("target") or "").lower()
    if v.role == "REGIONAL_LEAD":
        return v.region.lower() in t or "division head" in t
    return True


@router.get("/outbox")
def outbox(kind: str | None = None, channel: str | None = None, v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT message_id, created_at, digest_id, item_id, kind, channel, target, subject, "
                                            f"status, attempts, last_error, sent_at FROM {s}.outbox ORDER BY created_at DESC LIMIT 100")
        out = [store.row_iso(r) for r in rows if _outbox_visible(r, v)]
        if kind:
            out = [r for r in out if r["kind"] == kind.upper()]
        if channel:
            out = [r for r in out if r["channel"] == channel.lower()]
        if not v.see_compliance:
            out = [{**r, "subject": r["subject"] if "compliance" not in (r["target"] or "").lower() else
                    "Compliance alert (details restricted)"} for r in out]
        return out
    return read("outbox", ("lakebase", live), synthetic=lambda: snapshot.get("outbox", []), empty=[])


@router.get("/outbox/{message_id}")
def outbox_message(message_id: str, v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.outbox WHERE message_id = %s", (message_id,))
        if not rows or not _outbox_visible(rows[0], v):
            return None
        r = store.row_iso(rows[0])
        if not v.see_compliance and "compliance" in (r["target"] or "").lower():
            r["payload"] = None
            r["subject"] = "Compliance alert (details restricted)"
        return r
    return read("outbox.get", ("lakebase", live), synthetic=lambda: next(
        (m for m in snapshot.get("outbox_full", []) if m["message_id"] == message_id), None))


@router.post("/outbox/{message_id}/resend")
def resend(message_id: str, v: Viewer = Depends(viewer)) -> dict:
    if not v.permissions["admin"]:
        raise Forbidden("only an admin can re-send notifications")
    s = get_settings().pg_schema
    with lakebase.connection() as conn:
        rows = lakebase.fetch_all(conn, f"SELECT * FROM {s}.outbox WHERE message_id = %s", (message_id,))
        if not rows:
            raise NotFound(f"message {message_id} not found")
        r = rows[0]
        status, err = notify.deliver(r)
        conn.execute(f"UPDATE {s}.outbox SET status = %s, attempts = attempts + 1, last_error = %s, "
                     f"sent_at = CASE WHEN %s = 'SENT' THEN now() ELSE sent_at END WHERE message_id = %s",
                     (status, err, status, message_id))
        row = lakebase.fetch_all(conn, f"SELECT message_id, created_at, digest_id, item_id, kind, channel, target, subject, status, "
                                       f"attempts, last_error, sent_at FROM {s}.outbox WHERE message_id = %s", (message_id,))[0]
    return {"message": store.row_iso(row)}
