"""Lakebase (autoscale Postgres) connection pool for the app schema on branch `production` of the shared project.

* host: ``GET /api/2.0/postgres/<endpoint>`` → ``status.hosts.host`` (PGHOST from the app resource as fallback);
  macOS local dev pins ``hostaddr`` from ``dig`` (long host names break the system resolver)
* password: OAuth credential ``POST /api/2.0/postgres/credentials {"endpoint"}`` minted per physical connection
  from a cache refreshed 5 min before expiry; ``max_lifetime=3000`` keeps every connection under the ~1 h TTL
* user: ``PGUSER`` → ``DATABRICKS_CLIENT_ID`` (app SP on Apps) → the current workspace user (job run identity / CLI)
* ``check=ConnectionPool.check_connection`` survives scale-to-zero; a short circuit breaker stops a dead store from
  stalling every request for the pool timeout.
"""
from __future__ import annotations

import datetime as dt
import logging
import os
import shutil
import socket
import subprocess
import threading
import time
from contextlib import contextmanager
from typing import Any, Iterator

from backend.core.config import get_settings, workspace_client
from backend.core.errors import StoreUnavailable

log = logging.getLogger("uc12.lakebase")

_lock = threading.RLock()
_state: dict[str, Any] = {"host": None, "hostaddr": None, "token": None, "exp": 0.0, "pool": None, "user": None,
                          "open_until": 0.0, "last_error": None}
BREAKER_S = 20.0


def _host() -> str:
    s = get_settings()
    if _state["host"] is None:
        try:
            res = workspace_client().api_client.do("GET", f"/api/2.0/postgres/{s.endpoint_path}")
            _state["host"] = res["status"]["hosts"]["host"]
        except Exception:
            if os.environ.get("PGHOST"):
                _state["host"] = os.environ["PGHOST"]
            else:
                raise
        _state["hostaddr"] = _fallback_hostaddr(_state["host"])
    return _state["host"]


def _fallback_hostaddr(host: str) -> str | None:
    if get_settings().on_apps:
        return None
    try:
        socket.getaddrinfo(host, 5432)
        return None
    except OSError:
        pass
    dig = shutil.which("dig")
    if not dig:
        return None
    try:
        out = subprocess.run([dig, "+short", host], capture_output=True, text=True, timeout=5).stdout.split()
    except (OSError, subprocess.SubprocessError):
        return None
    ips = [x for x in out if x.count(".") == 3 and all(p.isdigit() for p in x.split("."))]
    return ips[-1] if ips else None


def _token() -> str:
    with _lock:
        if _state["token"] is None or time.time() > _state["exp"] - 300:
            res = workspace_client().api_client.do(
                "POST", "/api/2.0/postgres/credentials", body={"endpoint": get_settings().endpoint_path},
                headers={"Accept": "application/json", "Content-Type": "application/json"})
            if not isinstance(res, dict) or not res.get("token"):
                raise StoreUnavailable("Lakebase did not return a credential")
            exp = res.get("expiration_time")
            try:
                ts = dt.datetime.fromisoformat(str(exp).replace("Z", "+00:00")).timestamp()
            except (TypeError, ValueError):
                ts = time.time() + 3300
            _state["token"], _state["exp"] = str(res["token"]), ts
        return _state["token"]


def pg_user() -> str:
    if _state["user"]:
        return _state["user"]
    for var in ("PGUSER", "DATABRICKS_CLIENT_ID"):
        if os.environ.get(var):
            _state["user"] = os.environ[var]
            return _state["user"]
    _state["user"] = workspace_client().current_user.me().user_name or ""
    return _state["user"]


def _pool():
    import psycopg
    from psycopg_pool import ConnectionPool

    with _lock:
        if _state["pool"] is None:
            s = get_settings()
            parts = {"host": _host(), "port": "5432", "dbname": s.lakebase_database, "user": pg_user(),
                     "sslmode": "require", "connect_timeout": "8", "application_name": s.app_name[:60],
                     "options": f"-c search_path={s.pg_schema},public"}
            if _state["hostaddr"]:
                parts["hostaddr"] = _state["hostaddr"]
            conninfo = psycopg.conninfo.make_conninfo(**parts)

            class _TokenConnection(psycopg.Connection):  # type: ignore[type-arg]
                @classmethod
                def connect(cls, conninfo: str = "", **kwargs: Any):  # type: ignore[override]
                    kwargs["password"] = _token()
                    return super().connect(conninfo, **kwargs)

            _state["pool"] = ConnectionPool(
                conninfo, connection_class=_TokenConnection, kwargs={"autocommit": True}, min_size=0, max_size=6,
                max_lifetime=3000, max_idle=300, timeout=10.0, check=ConnectionPool.check_connection,
                name="uc12", open=True, reconnect_timeout=60)
        return _state["pool"]


@contextmanager
def connection() -> Iterator[Any]:
    """A pooled autocommit connection (use ``with conn.transaction():`` for writes). Raises StoreUnavailable."""
    if time.time() < _state["open_until"]:
        raise StoreUnavailable(f"Lakebase unavailable (circuit open: {_state['last_error']})")
    try:
        p = _pool()
        conn = p.getconn(timeout=10.0)
    except StoreUnavailable:
        raise
    except Exception as exc:  # noqa: BLE001
        _state["open_until"] = time.time() + BREAKER_S
        _state["last_error"] = f"{type(exc).__name__}: {str(exc)[:160]}"
        raise StoreUnavailable(f"Lakebase unavailable: {_state['last_error']}") from exc
    try:
        yield conn
    finally:
        try:
            p.putconn(conn)
        except Exception:  # noqa: BLE001
            log.debug("putconn failed", exc_info=True)


def fetch_all(conn, query: Any, params: Any = None) -> list[dict]:
    with conn.cursor() as cur:
        cur.execute(query, params)
        if cur.description is None:
            return []
        cols = [d.name for d in cur.description]
        return [dict(zip(cols, row)) for row in cur.fetchall()]


def ping() -> float:
    t0 = time.perf_counter()
    with connection() as conn:
        conn.execute("SELECT 1")
    return (time.perf_counter() - t0) * 1000.0


def close() -> None:
    with _lock:
        pool, _state["pool"] = _state["pool"], None
    if pool is not None:
        try:
            pool.close(timeout=2)
        except Exception:  # noqa: BLE001
            pass
