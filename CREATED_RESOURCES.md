# Workspace resources created by this build (stryker-uc12-revenue-updates)

Workspace: https://fevm-serverless-stable-bico5u.cloud.databricks.com (id 7474646946702553). Nothing outside these
names was created, modified or deleted.

| Type | Name / id | Link |
|---|---|---|
| Databricks App | `stryker-uc12-revenue-updates` (SP client id `a254688d-afbe-4847-aabc-2c8fb10eb6aa`) | https://stryker-uc12-revenue-updates-7474646946702553.aws.databricksapps.com · https://fevm-serverless-stable-bico5u.cloud.databricks.com/apps/stryker-uc12-revenue-updates |
| Lakeflow Job (serverless) | `stryker-uc12-revenue-updates-weekly` (job id `91174378624542`, schedule Mon 07:00 UTC, PAUSED) | https://fevm-serverless-stable-bico5u.cloud.databricks.com/jobs/91174378624542 |
| Genie space | `stryker-uc12-revenue-updates · Channel revenue` (`01f1f3ad10cc1e7aac1b746ff438de19`) | https://fevm-serverless-stable-bico5u.cloud.databricks.com/genie/rooms/01f1f3ad10cc1e7aac1b746ff438de19 |
| UC schema | `serverless_stable_bico5u_catalog.stryker_uc12_revenue_updates` (13 bronze + 5 silver + 4 gold tables) | https://fevm-serverless-stable-bico5u.cloud.databricks.com/explore/data/serverless_stable_bico5u_catalog/stryker_uc12_revenue_updates |
| UC grants | app SP: `USE CATALOG` on the catalog, `USE SCHEMA` + `SELECT` on the schema | — |
| Lakebase Postgres schema | `stryker_uc12_revenue_updates` in `databricks_postgres` on `projects/stryker-demo/branches/production` (owned by the app SP; 13 tables) | https://fevm-serverless-stable-bico5u.cloud.databricks.com/lakebase/projects/stryker-demo |
| Lakebase role | `dbrx-apps-…` LAKEBASE_OAUTH_V1 role of the app SP — created automatically by the app's `postgres` resource | — |
| Postgres grant | app SP grants `SELECT, INSERT, UPDATE` on its schema to the job publisher role (the deployer) | — |
| Secret scope | `stryker-uc12-revenue-updates` with key `agent-signing-key` (HMAC key for agent confirmation tokens; app resource READ) | — |
| Bundle state | `/Workspace/Users/suryasai.turaga@databricks.com/.bundle/stryker_uc12_revenue_updates/demo` | — |
