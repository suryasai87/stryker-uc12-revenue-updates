"""Row counts of every UC table and Lakebase table this build created (acceptance: each 1–100)."""
import json, os, subprocess, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
os.environ.setdefault("UC12_PROFILE", "fevm-serverless-stable-bico5u")
os.environ.setdefault("UC12_WAREHOUSE_ID", "caa78c73ee203340")
from backend.core import lakebase
from backend.core.sqlrun import WarehouseRunner
from backend.domain.schema import TABLES
from backend.routers.ops import UC_TABLES

fq = "serverless_stable_bico5u_catalog.stryker_uc12_revenue_updates"
uc = {r["name"]: r["n"] for r in WarehouseRunner().query(" UNION ALL ".join(f"SELECT '{t}' AS name, count(*) AS n FROM {fq}.{t}" for t in UC_TABLES))}
with lakebase.connection() as conn:
    pg = {name: lakebase.fetch_all(conn, f"SELECT count(*) AS n FROM stryker_uc12_revenue_updates.{name}")[0]["n"] for name, _, _ in TABLES}
bad = 0
print("UC table (serverless_stable_bico5u_catalog.stryker_uc12_revenue_updates)        rows")
for t in UC_TABLES:
    ok = 1 <= uc[t] <= 100
    bad += not ok
    print(f"  {t:<45} {uc[t]:>4} {'' if ok else '  <-- OUT OF RANGE'}")
print("Lakebase table (databricks_postgres.stryker_uc12_revenue_updates)              rows")
for t, n in pg.items():
    ok = 1 <= n <= 100
    bad += not ok
    print(f"  {t:<45} {n:>4} {'' if ok else '  <-- OUT OF RANGE'}")
print(f"{len(uc)} UC + {len(pg)} Lakebase tables, {bad} out of range")
sys.exit(1 if bad else 0)
