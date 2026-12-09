"""SQL runners shared by the app, the weekly job and the local bootstrap.

* ``WarehouseRunner`` — Statement Execution API on the SQL warehouse (the app's read tier; local bootstrap).
  ``wait_timeout`` must be 5–50 s: we wait ≤ 50 s server-side with ``on_wait_timeout=CONTINUE`` and keep polling.
  User values are bound as named parameters (``:name``), never interpolated.
* ``SparkRunner`` — ``spark.sql`` inside the serverless job (the same SQL text).

Both return rows as plain dicts with JSON-friendly values (dates → ISO strings, Decimal → float).
"""
from __future__ import annotations

import datetime as dt
import decimal
import json
import logging
import math
import time
from typing import Any, Protocol

from backend.core.config import get_settings, workspace_client

log = logging.getLogger("uc12.sql")

_INT = {"INT", "LONG", "SHORT", "BYTE", "INTEGER", "BIGINT", "SMALLINT", "TINYINT"}
_FLOAT = {"DOUBLE", "FLOAT", "DECIMAL", "REAL", "NUMERIC"}


class SqlError(RuntimeError):
    """kind: not_configured | not_found | permission | timeout | failed"""

    def __init__(self, message: str, kind: str = "failed") -> None:
        super().__init__(message)
        self.kind = kind


def classify(message: str) -> str:
    m = message.upper()
    if any(k in m for k in ("TABLE_OR_VIEW_NOT_FOUND", "SCHEMA_NOT_FOUND", "CATALOG_NOT_FOUND", "DOES NOT EXIST")):
        return "not_found"
    if any(k in m for k in ("PERMISSION_DENIED", "INSUFFICIENT_PERMISSIONS", "NOT AUTHORIZED", "USER DOES NOT HAVE")):
        return "permission"
    return "failed"


def plain(v: Any) -> Any:
    if isinstance(v, decimal.Decimal):
        f = float(v)
        return None if math.isnan(f) or math.isinf(f) else f
    if isinstance(v, dt.datetime):
        return v.isoformat()
    if isinstance(v, dt.date):
        return v.isoformat()
    if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
        return None
    if isinstance(v, (list, tuple)):
        return [plain(x) for x in v]
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    return v


class Runner(Protocol):
    def query(self, sql: str, params: dict[str, Any] | None = None) -> list[dict]: ...
    def execute(self, sql: str, params: dict[str, Any] | None = None) -> None: ...


def _param(name: str, value: Any):
    from databricks.sdk.service.sql import StatementParameterListItem

    if value is None:
        return StatementParameterListItem(name=name, value=None, type="STRING")
    if isinstance(value, bool):
        return StatementParameterListItem(name=name, value="true" if value else "false", type="BOOLEAN")
    if isinstance(value, int):
        return StatementParameterListItem(name=name, value=str(value), type="BIGINT")
    if isinstance(value, float):
        return StatementParameterListItem(name=name, value=repr(value), type="DOUBLE")
    if isinstance(value, dt.date) and not isinstance(value, dt.datetime):
        return StatementParameterListItem(name=name, value=value.isoformat(), type="DATE")
    return StatementParameterListItem(name=name, value=str(value), type="STRING")


def _coerce(raw: Any, type_name: str) -> Any:
    if raw is None:
        return None
    try:
        if type_name in _INT:
            return int(float(raw))
        if type_name in _FLOAT:
            v = float(raw)
            return None if math.isnan(v) or math.isinf(v) else v
        if type_name == "BOOLEAN":
            return str(raw).lower() in ("true", "1")
        if type_name in ("ARRAY", "MAP", "STRUCT"):
            return json.loads(raw)
    except (TypeError, ValueError):
        return None
    return raw


class WarehouseRunner:
    def __init__(self, warehouse_id: str | None = None, timeout_s: int = 120) -> None:
        self.warehouse_id = warehouse_id or get_settings().warehouse_id
        self.timeout_s = timeout_s

    def query(self, sql: str, params: dict[str, Any] | None = None, timeout_s: int | None = None) -> list[dict]:
        from databricks.sdk.service.sql import Disposition, ExecuteStatementRequestOnWaitTimeout, Format, StatementState

        if not self.warehouse_id:
            raise SqlError("no SQL warehouse configured (UC12_WAREHOUSE_ID)", "not_configured")
        w = workspace_client()
        timeout = timeout_s or self.timeout_s
        try:
            resp = w.statement_execution.execute_statement(
                warehouse_id=self.warehouse_id, statement=sql,
                parameters=[_param(k, v) for k, v in (params or {}).items()] or None,
                wait_timeout="50s", on_wait_timeout=ExecuteStatementRequestOnWaitTimeout.CONTINUE,
                format=Format.JSON_ARRAY, disposition=Disposition.INLINE)
        except Exception as exc:  # noqa: BLE001
            msg = f"{type(exc).__name__}: {str(exc)[:300]}"
            raise SqlError(f"warehouse request failed: {msg}", classify(msg)) from exc
        deadline = time.monotonic() + timeout
        while resp.status and resp.status.state in (StatementState.PENDING, StatementState.RUNNING):
            if time.monotonic() > deadline:
                try:
                    w.statement_execution.cancel_execution(resp.statement_id)
                except Exception:  # noqa: BLE001
                    log.debug("cancel failed", exc_info=True)
                raise SqlError(f"statement exceeded {timeout}s", "timeout")
            time.sleep(0.6)
            resp = w.statement_execution.get_statement(resp.statement_id)
        state = resp.status.state if resp.status else None
        if state != StatementState.SUCCEEDED:
            err = getattr(getattr(resp.status, "error", None), "message", None) or str(state)
            raise SqlError(f"statement {getattr(state, 'value', state)}: {err[:500]}", classify(err))
        cols = list(resp.manifest.schema.columns or []) if resp.manifest and resp.manifest.schema else []
        names = [c.name for c in cols]
        types = [str(getattr(c.type_name, "value", c.type_name) or "STRING").upper() for c in cols]
        data = list((resp.result.data_array if resp.result else None) or [])
        chunk = resp.result.next_chunk_index if resp.result else None
        while chunk is not None:
            part = w.statement_execution.get_statement_result_chunk_n(resp.statement_id, chunk)
            data.extend(part.data_array or [])
            chunk = part.next_chunk_index
        return [{names[i]: _coerce(v, types[i]) for i, v in enumerate(row)} for row in data]

    def execute(self, sql: str, params: dict[str, Any] | None = None) -> None:
        self.query(sql, params, timeout_s=max(self.timeout_s, 300))

    def ping(self) -> float:
        t0 = time.perf_counter()
        self.query("SELECT 1 AS ok", timeout_s=60)
        return (time.perf_counter() - t0) * 1000.0


class SparkRunner:
    """Runs the same statements through ``spark.sql`` (serverless job). Named params use spark's ``args``."""

    def __init__(self, spark) -> None:
        self.spark = spark

    def query(self, sql: str, params: dict[str, Any] | None = None) -> list[dict]:
        df = self.spark.sql(sql, args=params or None) if params else self.spark.sql(sql)
        return [{k: plain(v) for k, v in r.asDict(recursive=True).items()} for r in df.collect()]

    def execute(self, sql: str, params: dict[str, Any] | None = None) -> None:
        if params:
            self.spark.sql(sql, args=params)
        else:
            self.spark.sql(sql)
