# Stryker UC12 · Revenue Updates for the Division Head

Weekly auto-updates for a global Division Head built from revenue in **Oracle NetSuite** and **Microsoft Dynamics 365
F&O**, conformed through a separate **Global MDM** box; a chat for follow-up questions (Genie); Microsoft Teams alerts
(Adaptive Cards through a notification outbox); source-to-target mapping docs; the architecture; and the pipelines.

**App:** https://stryker-uc12-revenue-updates-7474646946702553.aws.databricksapps.com (workspace
`fevm-serverless-stable-bico5u`). Full documentation: [docs/PROJECT_DOCUMENTATION.md](docs/PROJECT_DOCUMENTATION.md).
Workspace resources: [CREATED_RESOURCES.md](CREATED_RESOURCES.md). API contract: [CONTRACT.md](CONTRACT.md).

## What the weekly update answers (per region: Americas · EEMEA · APAC)
1. Top 10 and bottom 10 selling channels by rolling 13-week net revenue (invoices − credit memos, USD).
2. Active channels with zero or negative sales.
3. Channels with contracts expiring within 90 days (plus channels still invoicing after their contract expired).
4. Channels with legal or compliance issues (open MDM cases, legal review, MDM block not propagated to the ERP).

## Screens
How It Works · Weekly Update · Digest history · Chat · Mapping docs · Pipelines · Alerting & Teams · Data model · Admin.

## Layout
```
app/            Databricks App (FastAPI app.py + backend/ + static/ built by the frontend)
frontend/       React 19 + Vite 8 + TypeScript + Tailwind v4 + framer-motion + recharts + React Flow
src/synth/      deterministic synthetic bronze generator (≤ 100 rows per table)
src/jobs/       weekly job entry point (validate_sources → build_silver → build_gold → publish_digest)
app/backend/pipeline/medallion.py   the bronze → silver → gold SQL (shared by the job and local runs)
app/backend/model/mapping.yml       source-to-target mapping (Mapping page + CSV/Markdown export)
resources/      bundle resources (app, job)      scripts/   deploy, Genie space, backfill, snapshot, helpers
tests/          pytest (offline) + tests/ui/e2e.py (Playwright against the deployed app)
```

## Run / redeploy
```bash
# 1 synthetic bronze (idempotent)            2 Genie space (idempotent, verifies example SQL)
scripts/py.sh python src/synth/generate.py --load
scripts/py.sh python scripts/create_genie_space.py
# 3 build the UI, deploy the bundle (app + job), UC grants, start the app, verify
scripts/deploy.sh
# 4 history digests (runs the real job for past weeks), then the current week from the app's Pipelines page (Run now)
scripts/backfill.sh 2026-11-15 2026-11-22 2026-11-29
# tests
scripts/py.sh python -m pytest tests -q                      # offline backend
(cd frontend && npm test)                                     # vitest
uv run --with playwright --index-url https://pypi-proxy.dev.databricks.com/simple/ python tests/ui/e2e.py --run-job --agent
```
Profile: always `--profile fevm-serverless-stable-bico5u` (PAT); the deployed app is called with the OAuth profile
`fevm-serverless-stable-bico5u-oauth` (`scripts/call.sh GET /api/health`).

Teams and email are **SIMULATED** unless `TEAMS_WEBHOOK_URL` / `SMTP_*` + `DIGEST_EMAIL_TO` are set on the app (and
`--teams-webhook-secret scope/key` on the job): the cards are stored in the outbox and rendered in-app.
