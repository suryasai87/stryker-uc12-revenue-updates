"""Settings from the environment (Databricks Apps injects the resource values through the bundle `config.env`).

Nothing workspace-specific is hard-coded beyond documented defaults for this demo workspace; every value can be
overridden by env. On Databricks Apps the SDK profile stays UNSET (injected SP env auth); locally `UC12_PROFILE`
selects the CLI profile.
"""
from __future__ import annotations

import os
import re
import threading
from dataclasses import dataclass
from functools import lru_cache

VERSION = "1.0.0"
_PLAIN = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")


def _env(name: str, default: str = "") -> str:
    v = os.environ.get(name, "").strip()
    return default if v in ("", "none", "None") else v


@dataclass(frozen=True)
class Settings:
    app_name: str
    catalog: str
    schema: str
    warehouse_id: str
    pg_schema: str
    lakebase_project: str
    lakebase_branch: str
    lakebase_endpoint: str
    lakebase_database: str
    job_id: int | None
    genie_space_id: str
    llm_endpoint: str
    bootstrap_admins: tuple[str, ...]
    teams_webhook_url: str
    smtp_host: str
    smtp_port: int
    smtp_user: str
    smtp_password: str
    smtp_from: str
    digest_email_to: str
    agent_signing_key: str
    host: str
    profile: str
    on_apps: bool

    @property
    def fq(self) -> str:
        return f"{self.catalog}.{self.schema}"

    @property
    def endpoint_path(self) -> str:
        return f"projects/{self.lakebase_project}/branches/{self.lakebase_branch}/endpoints/{self.lakebase_endpoint}"

    def table(self, name: str) -> str:
        return f"{self.catalog}.{self.schema}.{name}"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    job = _env("UC12_JOB_ID")
    host = _env("DATABRICKS_HOST")
    if host and not host.startswith("http"):
        host = "https://" + host
    pg_schema = _env("UC12_PG_SCHEMA", "stryker_uc12_revenue_updates")
    if not _PLAIN.match(pg_schema):
        raise ValueError(f"invalid Postgres schema name {pg_schema!r}")
    return Settings(
        app_name=_env("UC12_APP_NAME", "stryker-uc12-revenue-updates"),
        catalog=_env("UC12_CATALOG", "serverless_stable_bico5u_catalog"),
        schema=_env("UC12_SCHEMA", "stryker_uc12_revenue_updates"),
        warehouse_id=_env("UC12_WAREHOUSE_ID") or _env("DATABRICKS_WAREHOUSE_ID"),
        pg_schema=pg_schema,
        lakebase_project=_env("UC12_LAKEBASE_PROJECT", "stryker-demo"),
        lakebase_branch=_env("UC12_LAKEBASE_BRANCH", "production"),
        lakebase_endpoint=_env("UC12_LAKEBASE_ENDPOINT", "primary"),
        lakebase_database=_env("UC12_LAKEBASE_DATABASE", "databricks_postgres"),
        job_id=int(job) if job.isdigit() else None,
        genie_space_id=_env("UC12_GENIE_SPACE_ID"),
        llm_endpoint=_env("UC12_LLM_ENDPOINT", "databricks-claude-sonnet-5"),
        bootstrap_admins=tuple(sorted({e.strip().lower() for e in _env("BOOTSTRAP_ADMINS").split(",") if "@" in e})),
        teams_webhook_url=_env("TEAMS_WEBHOOK_URL"),
        smtp_host=_env("SMTP_HOST"),
        smtp_port=int(_env("SMTP_PORT", "587") or 587),
        smtp_user=_env("SMTP_USER"),
        smtp_password=_env("SMTP_PASSWORD"),
        smtp_from=_env("SMTP_FROM"),
        digest_email_to=_env("DIGEST_EMAIL_TO"),
        agent_signing_key=_env("AGENT_SIGNING_KEY"),
        host=host.rstrip("/"),
        profile=_env("UC12_PROFILE"),
        on_apps=bool(os.environ.get("DATABRICKS_APP_NAME") or os.environ.get("DATABRICKS_APP_PORT")),
    )


_client = None
_client_lock = threading.Lock()


def workspace_client():
    """One cached WorkspaceClient: injected SP auth on Apps / runtime auth in jobs, the CLI profile locally."""
    global _client
    with _client_lock:
        if _client is None:
            from databricks.sdk import WorkspaceClient

            s = get_settings()
            _client = WorkspaceClient(profile=s.profile) if (s.profile and not s.on_apps) else WorkspaceClient()
        return _client


def workspace_host() -> str:
    s = get_settings()
    if s.host:
        return s.host
    try:
        return (workspace_client().config.host or "").rstrip("/")
    except Exception:  # noqa: BLE001
        return ""
