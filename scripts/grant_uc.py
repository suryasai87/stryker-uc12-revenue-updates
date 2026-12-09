"""UC grants for the app service principal (by its application/client id, in backticks)."""
import json, os, subprocess, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
P = os.environ.get("UC12_PROFILE", "fevm-serverless-stable-bico5u")
os.environ.setdefault("UC12_PROFILE", P)
os.environ.setdefault("UC12_WAREHOUSE_ID", "caa78c73ee203340")
from backend.core.sqlrun import WarehouseRunner
app = json.loads(subprocess.check_output(["databricks", "apps", "get", "stryker-uc12-revenue-updates", "--profile", P, "-o", "json"]))
sp = app["service_principal_client_id"]
r = WarehouseRunner()
for stmt in [f"GRANT USE CATALOG ON CATALOG serverless_stable_bico5u_catalog TO `{sp}`",
             f"GRANT USE SCHEMA, SELECT ON SCHEMA serverless_stable_bico5u_catalog.stryker_uc12_revenue_updates TO `{sp}`"]:
    r.execute(stmt)
    print("ok:", stmt.replace(sp, "<app-sp>"))
