# stryker-uc12-revenue-updates — build contract

Use case 12 (Stryker): a weekly auto-update for a global Division Head built from revenue in **Oracle NetSuite** and
**Microsoft Dynamics 365 F&O**, conformed through a separate **Global MDM** box; chat for follow-up questions; Teams
alerts; mapping docs; architecture; pipelines. Databricks App + Lakebase + Unity Catalog + serverless job + Genie.

The weekly update answers exactly four questions, per region (Americas · EEMEA · APAC):
1. **Top 10 and bottom 10 selling channels** by rolling 13-week net revenue (invoices − credit memos, USD).
   Bottom 10 = the lowest-revenue channels with positive net revenue that are not already in the region's top 10.
2. **Active channels with zero or negative sales** (MDM lifecycle ACTIVE; net ≤ 0 over the window).
3. **Channels with expiring contracts**: an ACTIVE / IN_RENEWAL contract ending within **≤ 90 days** of the as-of
   date, plus channels still invoicing after their only contract expired (EXPIRED_SELLING).
4. **Channels with legal or compliance issues**: open MDM compliance cases or legal status UNDER_REVIEW / BLOCKED
   (MDM_BLOCK_NOT_IN_ERP when an MDM block was not propagated to the ERP that keeps invoicing).

## Fixed names
| Item | Value |
|---|---|
| Workspace / profile | https://fevm-serverless-stable-bico5u.cloud.databricks.com · `fevm-serverless-stable-bico5u` |
| App | `stryker-uc12-revenue-updates` |
| UC | `serverless_stable_bico5u_catalog.stryker_uc12_revenue_updates` |
| Lakebase | project `stryker-demo`, branch `production`, database `databricks_postgres`, schema `stryker_uc12_revenue_updates` (owned by the app SP) |
| Job | `stryker-uc12-revenue-updates-weekly` (serverless, Mon 07:00 UTC, PAUSED) |
| Genie space | `stryker-uc12-revenue-updates · Channel revenue` |
| LLM | `databricks-claude-sonnet-5` |

## Layout
```
app/                 Databricks App source root (app.py, requirements.txt, backend/, static/ ← vite build)
frontend/            React 19 + Vite 8 + TS + Tailwind v4 (builds into ../app/static, assets under /assets)
src/synth/           deterministic synthetic bronze generator (≤100 rows per table)
src/pipeline/        medallion SQL (bronze → silver → gold) shared by the job and local bootstrap
src/jobs/            weekly job entry point (tasks: validate_sources → build_silver → build_gold → publish_digest)
model/               mapping.yml (source-to-target mapping, single source of truth)
resources/           bundle resources (app, job)
scripts/             deploy, genie space, snapshot export, e2e
tests/               pytest (offline) + ui e2e (Playwright)
```

## API (all under /api; types in `frontend/src/lib/types.ts`)
Reads → 200 `Envelope<T>` (never 5xx). Writes → typed `ApiError` 400/403/404/409/503.
Identity = `X-Forwarded-Email` (local: `X-Debug-Email` or the CLI user). Admins may send `X-View-As`.

| Method | Path | Returns |
|---|---|---|
| GET | /api/health | Health |
| GET | /api/me | Envelope<Me> |
| GET | /api/digests/current | Envelope<Digest \| null> |
| GET | /api/digests | Envelope<DigestListItem[]> |
| GET | /api/digests/{digest_id} | Envelope<Digest \| null> |
| GET | /api/channels/{golden_channel_id} | Envelope<ChannelDetail \| null> |
| GET | /api/watch-items?status=&section= | Envelope<WatchItem[]> |
| GET | /api/watch-items/{item_id}/events | Envelope<WatchItemEvent[]> |
| POST | /api/watch-items/{item_id}/action | {item, event} |
| GET | /api/chat/suggestions | Envelope<{genie_space_id, genie_url, questions}> |
| POST | /api/chat/ask | {message: ChatMessage} (RUNNING) |
| GET | /api/chat/messages/{message_id} | Envelope<ChatMessage> |
| GET | /api/chat/threads | Envelope<{thread_id,title,last_at,messages}[]> |
| GET | /api/chat/threads/{thread_id} | Envelope<ChatMessage[]> |
| POST | /api/agent/explain | {run: AgentRun} |
| GET | /api/agent/runs/{run_id} | Envelope<AgentRun> |
| POST | /api/agent/runs/{run_id}/confirm | {item, replayed} |
| GET | /api/mapping | Envelope<MappingDoc> |
| GET | /api/mapping/export.csv · /api/mapping/export.md | file |
| GET | /api/pipelines | Envelope<PipelinesInfo> |
| POST | /api/pipelines/run | {run: JobRun} |
| GET | /api/pipelines/runs/{run_id} | Envelope<JobRun> |
| GET | /api/alerting | Envelope<AlertingInfo> |
| PUT | /api/alerting/rules/{rule_id} | {rule} |
| PUT | /api/alerting/settings/{key} | {setting} |
| GET | /api/alerting/history | Envelope<RuleChange[]> |
| GET | /api/outbox | Envelope<OutboxMessage[]> |
| GET | /api/outbox/{message_id} | Envelope<OutboxMessage> (with payload) |
| POST | /api/outbox/{message_id}/resend | {message} |
| GET | /api/data-model | Envelope<DataModelPayload> |
| GET | /api/platform/resources | Envelope<{groups}> |
| GET | /api/admin/grants · /api/admin/audit | Envelope<RoleGrant[]> · Envelope<AccessAudit[]> |
| POST | /api/admin/grants · /api/admin/grants/revoke · /api/admin/reset-triage | writes |

## Roles
ADMIN (everything) · DIVISION_HEAD (global, compliance detail, triage all, edit rules, run job) · REGIONAL_LEAD +
region (own region only, triage non-compliance items of the region, compliance detail redacted) · COMPLIANCE (all
regions, compliance detail, triage COMPLIANCE) · REVOPS (all regions, run job, pipelines/mapping, no compliance
detail) · VIEWER (default for users without a grant: read-only, no compliance detail). Deployer = bootstrap admin
(`BOOTSTRAP_ADMINS` env set from the CLI user at deploy). Last-admin guard on revoke. Every grant/revoke audited.

## Screens (sidebar order)
1. How It Works (`/`) · 2. Weekly Update (`/weekly`) · 3. Digest history (`/history`, `/history/:digestId`) ·
4. Chat (`/chat`) · 5. Mapping docs (`/mapping`) · 6. Pipelines (`/pipelines`) · 7. Alerting & Teams (`/alerting`) ·
8. Data model (`/data-model`) · 9. Admin (`/admin`).
