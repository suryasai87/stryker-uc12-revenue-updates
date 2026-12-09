"""Stryker UC12 · Revenue Updates — FastAPI monolith (Databricks Apps entry point: ``python app.py``).

* ``/api/*``  the API of CONTRACT.md (backend.routers)
* ``/``       the React UI built into ``static/`` (``/assets`` mounted, SPA fallback registered AFTER every API route)
* startup     background thread: Lakebase migrations as the app SP (retry 0/15/60/180 s) → then every 10 min the
              escalation sweep + re-delivery of PENDING/FAILED outbox rows. A store outage never blocks startup.
* errors      AppError → {detail, code} + status; validation → 400; a crash on a GET under /api → 200 labelled
              synthetic envelope (reads never 5xx); store errors on writes → 503.
"""
from __future__ import annotations

import datetime as dt
import logging
import os
import sys
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.exceptions import RequestValidationError  # noqa: E402
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from starlette.exceptions import HTTPException as StarletteHTTPException  # noqa: E402

from backend.core.config import VERSION, get_settings  # noqa: E402
from backend.core.errors import AppError  # noqa: E402
from backend.routers import ROUTERS  # noqa: E402
from backend.routers.platform import STATE  # noqa: E402

logging.basicConfig(level=os.environ.get("UC12_LOG_LEVEL", "INFO").upper(),
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("uc12.app")
STATIC = APP_DIR / "static"
SWEEP_EVERY_S = 600


def _background() -> None:
    from backend.domain import agent, notify, publish, schema, watch
    from backend.core import lakebase

    for delay in (0, 15, 60, 180):
        if delay:
            time.sleep(delay)
        try:
            res = schema.migrate()
            STATE["migrations"] = res["status"] + (f" (missing {res['missing_indexes']})" if res["missing_indexes"] else "")
            log.info("migrations: %s", res)
            break
        except Exception as exc:  # noqa: BLE001
            STATE["migrations"] = f"failed: {type(exc).__name__}"
            log.warning("migrations failed (%s) — retrying", exc)
    else:
        return
    agent.mark_stale_runs()
    while True:
        try:
            _, rules, _ = publish.load_config()
            s = get_settings().pg_schema
            with lakebase.connection() as conn:
                with conn.transaction():
                    ids = watch.sweep(conn, s, rules, dt.datetime.now(dt.timezone.utc), None)
                pending = [r["message_id"] for r in lakebase.fetch_all(
                    conn, f"SELECT message_id FROM {s}.outbox WHERE status = 'PENDING' AND created_at < now() - interval '2 minutes'")]
            notify.dispatch(ids + pending)
            if ids:
                log.info("escalation sweep: %d escalation(s)", len(ids))
        except Exception:  # noqa: BLE001 — the sweeper never dies
            log.info("sweep failed", exc_info=True)
        time.sleep(SWEEP_EVERY_S)


@asynccontextmanager
async def lifespan(_: FastAPI):
    if os.environ.get("UC12_SKIP_STARTUP", "").lower() not in ("1", "true"):
        threading.Thread(target=_background, name="uc12-startup", daemon=True).start()
    yield
    from backend.core import lakebase

    lakebase.close()


def create_app() -> FastAPI:
    app = FastAPI(title="Stryker UC12 · Revenue Updates", version=VERSION, lifespan=lifespan,
                  docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")

    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(exc.body(), status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        parts = []
        for e in exc.errors()[:5]:
            loc = ".".join(str(x) for x in e.get("loc", []) if x not in ("body", "query", "path"))
            parts.append(f"{loc}: {e.get('msg')}" if loc else str(e.get("msg")))
        return JSONResponse({"detail": "; ".join(parts) or "invalid request", "code": "validation"}, status_code=400)

    @app.exception_handler(StarletteHTTPException)
    async def _http(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, f"http_{exc.status_code}")
        return JSONResponse({"detail": str(exc.detail), "code": code}, status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled error on %s %s", request.method, request.url.path)
        if request.method == "GET" and request.url.path.startswith("/api/"):
            return JSONResponse({"source": "synthetic", "as_of": None, "data": None,
                                 "degraded_reason": f"unexpected error ({type(exc).__name__})"}, status_code=200)
        name = type(exc).__module__ + "." + type(exc).__name__
        if name.startswith("psycopg") or "pool" in name.lower():
            return JSONResponse({"detail": f"Lakebase unavailable ({type(exc).__name__})", "code": "store_unavailable"},
                                status_code=503)
        return JSONResponse({"detail": f"unexpected error ({type(exc).__name__}: {str(exc)[:200]})", "code": "internal"},
                            status_code=500)

    for r in ROUTERS:
        app.include_router(r)

    if (STATIC / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=STATIC / "assets"), name="assets")

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def _api_404(rest: str) -> JSONResponse:
        return JSONResponse({"detail": f"no API route /api/{rest}", "code": "not_found"}, status_code=404)

    @app.get("/{full_path:path}", include_in_schema=False)
    def _spa(full_path: str):
        root = STATIC.resolve()
        if full_path:
            cand = (root / full_path).resolve()
            if cand.is_file() and root in cand.parents:
                return FileResponse(cand)
        index = root / "index.html"
        if index.is_file():
            return FileResponse(index, headers={"Cache-Control": "no-cache"})
        return HTMLResponse("<!doctype html><title>Revenue Updates</title><body style='font-family:system-ui;padding:2rem'>"
                            "<h1>Revenue Updates</h1><p>The API is running (<a href='/api/health'>/api/health</a>). "
                            "The web UI has not been built into <code>static/</code> for this deployment.</p></body>")

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("DATABRICKS_APP_PORT") or os.environ.get("UC12_PORT") or "8000")
    uvicorn.run(app, host="0.0.0.0", port=port, workers=1, proxy_headers=True, forwarded_allow_ips="*",
                log_level=os.environ.get("UC12_LOG_LEVEL", "info").lower())
