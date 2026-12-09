# Stryker UC12 · Revenue Updates — project documentation

**Requirement (Use-Case-12, Sandeep Aneja):** weekly auto-updates for the head of a global division from revenue
sourced from Oracle NetSuite and Microsoft Dynamics ERP, with master data on a separate custom MDM box; a chat for
follow-up questions; the four questions (top 10 / bottom 10 selling channels by region; active channels with zero or
negative sales; channels with expiring contracts; channels with legal or compliance issues); mapping docs with the
source systems, a draft architecture diagram, pipelines, and Teams for the alert mechanism.

| | |
|---|---|
| App | https://stryker-uc12-revenue-updates-7474646946702553.aws.databricksapps.com |
| Workspace | https://fevm-serverless-stable-bico5u.cloud.databricks.com (profile `fevm-serverless-stable-bico5u`) |
| Weekly job | `stryker-uc12-revenue-updates-weekly` (id 91174378624542) — serverless, Mondays 07:00 UTC, **paused**; Run now from the app |
| Genie space | `stryker-uc12-revenue-updates · Channel revenue` (01f1f3ad10cc1e7aac1b746ff438de19) |
| UC | `serverless_stable_bico5u_catalog.stryker_uc12_revenue_updates` |
| Lakebase | project `stryker-demo` · branch `production` · `databricks_postgres` · schema `stryker_uc12_revenue_updates` (owned by the app SP) |

## 1. Architecture

```
 Oracle NetSuite ─┐  SuiteQL extract             Unity Catalog (Delta)                       Lakebase (Postgres, app SP owns)
 Dynamics 365 F&O ┼─ Synapse Link ─▶ bronze ─▶ silver (MDM crosswalk, sign rules, FX→USD) ─▶ gold ─┐
 Global MDM box ──┘  MDM publication views        native fields   DQ exceptions                    │
                                                                                                   ▼
             serverless job  validate_sources → build_silver → build_gold → publish_digest ──▶ digest · watch items · outbox
                                                                                                   │            │
                         Genie space over gold ◀── chat ── Revenue Updates app (FastAPI + React) ◀─┘            ▼
                         Agent (claude-sonnet-5, read-only tools) ◀── Explain with AI           Teams adapter (Adaptive Card)
                                                                                                 email adapter (SMTP)
```
The **How It Works** page animates the same flow and lists deep links ("Where it runs") built at request time from
`DATABRICKS_HOST` and the app's resources. The **Data model** page is the zoomable ER explorer (Architecture →
Domains → Entities → Columns) with the source systems outside the Databricks boundary.

**Decisions**
- **Modern stack monolith** (React 19 + Vite 8 + Tailwind v4 HSL tokens + framer-motion + recharts + React Flow, FastAPI
  `app.py` serving `static/`). One bundle deploys the app and the job.
- **Medallion in UC through one SQL module** (`app/backend/pipeline/medallion.py`): the job runs it with `spark.sql` on
  serverless compute; the local bootstrap runs the same text on the SQL warehouse.
- **Rolling 13-week net revenue** ranks channels (a weekly window of ~100 invoices would rank on noise): the digest is
  published weekly, ranks on the 13 weeks ending the as-of Sunday, and shows the as-of week separately.
- **Bottom 10** = the lowest-revenue channels with positive net revenue that are not already in the region's top 10
  (no overlap). Zero/negative channels are their own section (question 2).
- **Contract horizon ≤ 90 days** (governed setting). A renewal countersigned on/before the as-of date clears the flag;
  channels invoicing after their only contract expired are flagged `EXPIRED_SELLING`.
- **Legal/compliance** = open MDM compliance case at the as-of date, or MDM legal status UNDER_REVIEW/BLOCKED. An MDM
  block with later ERP invoices is `MDM_BLOCK_NOT_IN_ERP` (CRITICAL) — the MDM box and the ERPs are separate systems.
- **FX:** group reporting uses the MDM month-average rate to USD; the ERP's own rates (to the subsidiary/accounting
  currency) are kept in bronze for reconciliation only.
- **A digest is one immutable Lakebase row** (sections as JSONB): what the Division Head was sent that week; the live
  triage status is overlaid on read. This also keeps every table ≤ 100 rows.
- **The job publishes** (digest, watch items, Teams card, email, alerts, escalations) as its run identity (the
  deployer). The app SP owns the schema and grants the publisher role `SELECT, INSERT, UPDATE` at startup
  (`UC12_PUBLISHER_PG_ROLE`), so the design does not rely on `databricks_superuser`.
- **Transactional outbox:** notifications are written in the publish transaction and delivered after commit by
  adapters; without `TEAMS_WEBHOOK_URL` / SMTP they are marked **SIMULATED** and rendered in-app exactly as stored.
- **Agent durability:** the Agent Bricks durable runtime was not used (time box); runs and steps are persisted in
  Lakebase (`agent_run`) by a background thread and polled by the UI; a restart marks stale runs FAILED.

## 2. Data model

### Unity Catalog (`serverless_stable_bico5u_catalog.stryker_uc12_revenue_updates`) — every table and column has a COMMENT
| Layer | Table | Rows | Content |
|---|---|---|---|
| bronze · NetSuite | bronze_netsuite_subsidiary | 10 | SuiteQL `subsidiary` |
| | bronze_netsuite_customer | 57 | `customer` = channels/partners (name variants, legacy duplicate, intercompany) |
| | bronze_netsuite_transaction | 62 | `transaction` CustInvc / CustCred headers (one voided) |
| | bronze_netsuite_transactionline | 62 | `transactionLine` item lines in NetSuite posting sign |
| bronze · D365 | bronze_d365_custtable | 35 | `CustTable` (+ DirPartyTable name), alpha-3 countries, BLOCKED enum |
| | bronze_d365_custinvoicejour | 37 | `CustInvoiceJour` (EXCHRATE ×100, credit notes negative) |
| | bronze_d365_custinvoicetrans | 37 | `CustInvoiceTrans` with financial dimensions |
| bronze · MDM | bronze_mdm_channel_golden | 78 | golden channel, lifecycle, legal status, survivorship, steward |
| | bronze_mdm_xref | 89 | source crosswalk (match method/score, survivor, effective dates) |
| | bronze_mdm_region_hierarchy | 26 | country → sub-region → region (Americas, EEMEA, APAC) |
| | bronze_mdm_contract | 82 | contract master (start/end, auto-renew, status, signed date) |
| | bronze_mdm_compliance_case | 12 | legal & compliance cases |
| | bronze_mdm_fx_rate | 75 | month-average FX to USD |
| silver | silver_channel | 78 | conformed golden channels + crosswalk coverage |
| | silver_channel_contract | 82 | conformed contracts |
| | silver_compliance_case | 12 | conformed cases |
| | silver_revenue_line | 95 | NetSuite + D365 lines → golden channel, signed, USD |
| | silver_dq_exception | 4 | voided, 2 intercompany, 1 unmapped account |
| gold | gold_channel_weekly_revenue | ≤ 95 | golden channel × ISO week |
| | gold_channel_scorecard | 78 | per channel as of the digest week (rank, contract, compliance) |
| | gold_weekly_update_facts | 89 | the four questions as rows |
| | gold_dq_check_result | 17 | data-quality checks of the last run |

### Lakebase app schema (`stryker_uc12_revenue_updates`, owned by the app SP)
`digest` (one row per published week) · `watch_item` (tracked findings + triage state + escalation level + SLA clock) ·
`watch_item_event` (append-only history) · `outbox` (Teams cards / emails / alerts / escalations) · `job_run` (runs
started from the app) · `alert_rule` + `digest_setting` (governed configuration) · `rule_change` (change history) ·
`app_role_grant` + `access_audit` · `chat_message` · `agent_run` · `agent_action` (confirmed proposals; partial UNIQUE
indexes enforce one use per token and per idempotency key; the app checks they exist at startup).

### Planted scenarios (deterministic generator `src/synth/generate.py`, seed 1207)
10 cross-ERP duplicate channels (NetSuite + D365 name variants) and one legacy intra-NetSuite duplicate resolved by the
crosswalk · NetSuite negative posting sign · D365 EXCHRATE ×100 · 3 channels whose credit memos exceed invoices (one per
region, in W47/W48/W49) · 6 active channels with zero sales (one ages out of the window in W48) · contracts expiring
with/without auto-renew or renewal, one expired contract still invoicing, one renewal signed mid-history · 12
compliance cases incl. a sanctions match whose MDM block was not propagated to D365 · a voided invoice, two
intercompany sales and an unmapped D365 account · rank movers (a Mako SmartRobotics order, a consolidated D365 order,
large invoices ageing out of the window).

## 3. Business rules
| Rule | Definition |
|---|---|
| Net revenue | invoices − credit memos in USD (NetSuite: −foreignamount; D365: LINEAMOUNT), × MDM month-average rate |
| Rolling window | 13 weeks ending the as-of Sunday (`rolling_weeks`, governed) |
| Rank | `rank()` within region over channels with net > 0 |
| Top N / bottom N | rank ≤ N / the N lowest positive channels outside the top N (`top_n`, `bottom_n`, governed) |
| Active zero/negative | MDM lifecycle ACTIVE and net ≤ 0 |
| Expiring | contract in force, 0 ≤ days to end ≤ 90, no successor signed |
| Expired selling | no contract in force, invoices dated after the last contract end |
| Compliance | case opened ≤ as-of and not closed by then, or legal status UNDER_REVIEW / BLOCKED in force |
| MDM block not in ERP | legal BLOCKED since D and an invoice dated ≥ D |

**Alert rules** (Lakebase `alert_rule`, editable by the Division Head/admin with a reason, versioned, every change in
`rule_change`): COMPLIANCE_HIGH_REVENUE (HIGH case on a channel ≥ $250k → CRITICAL, Teams compliance + Division Head,
SLA 24 h) · MDM_BLOCK_STILL_INVOICING (CRITICAL, SLA 24 h) · CONTRACT_EXPIRING_NO_RENEWAL (≤ 30 days, no auto-renew,
not in renewal → HIGH, regional Teams, SLA 72 h) · CONTRACT_EXPIRED_SELLING (HIGH, SLA 48 h) · NEGATIVE_NET_REVENUE
(≤ −$10k → HIGH, SLA 72 h) · ACTIVE_ZERO_SALES (MEDIUM, digest only) · WEEKLY_DIGEST_DELIVERY (Teams + email).

**Watch items and escalation:** every ZERO_NEGATIVE / CONTRACT / COMPLIANCE fact becomes a watch item (deduplicated by
`section:golden_channel_id`). Rules that fire send one immediate alert per item × rule. The SLA clock starts when an
item first reaches HIGH/CRITICAL; an unacknowledged item escalates one level per elapsed SLA (Regional Lead →
Division Head → Chief Compliance Officer for compliance), computed by the job at publish time and by the app's sweep
every 10 minutes. Items that disappear from the facts are auto-resolved; a resolved condition that returns is reopened.
**Triage** (Acknowledge / Assign / Escalate / Dismiss / Resolve / Reopen) is human, permission-checked, needs a reason
for Dismiss/Escalate/Resolve/Reopen, uses optimistic concurrency (`expected_status` → 409) and writes
`watch_item_event`.

**Roles:** ADMIN · DIVISION_HEAD (global, compliance detail, triage all, edit rules, run job) · REGIONAL_LEAD + region
(own region only, triage non-compliance, compliance detail redacted) · COMPLIANCE (all regions, compliance triage) ·
REVOPS (run job, no compliance detail) · VIEWER (default). The deployer is the bootstrap admin (`BOOTSTRAP_ADMINS` from
the CLI user at deploy); admins grant/revoke in-app with a reason (audited, last-admin guard) and can **view as** any
persona (`X-View-As`). One redaction module (`domain/redact.py`) covers API responses, Genie rows, agent tool results
and agent output.

**Agent** (`domain/agent.py`): read-only typed tools bound to the item's channel (no model-supplied ids), tool results
are data, typed output (pydantic `extra=forbid`), grounding enforced (evidence ids must come from this run's tool
results), one repair round. The only side effect is a *proposed* ACKNOWLEDGE / ESCALATE / ASSIGN that the user confirms
with an HMAC-signed one-use token (TTL 600 s, key from the secret scope) through the same governed triage function.

## 4. Mapping docs, pipelines, alerting
- **Mapping:** `app/backend/model/mapping.yml` (46 rows: NetSuite → bronze → silver/gold, D365 → …, MDM crosswalk;
  field, type, transformation rule, DQ check). The page validates every bronze/target column against the live UC
  tables and exports CSV / Markdown (`/api/mapping/export.csv|md`).
- **Pipelines:** the job's DAG, schedule (paused), last runs with task states and durations (Jobs API as the app SP,
  `CAN_MANAGE_RUN`), Run now with an as-of week, DQ checks, table row counts.
- **Alerting & Teams:** adapter status, rules and settings editor, escalation matrix, Adaptive Card schema, change
  history, and the outbox with a Teams-style render of each stored card.

## 5. Redeploy
See README. Order: generator → Genie space → `scripts/deploy.sh` (build UI, bundle deploy, UC grants, bundle run,
verify) → `scripts/backfill.sh` for history → Run now from the app.

## 6. Test results (2026-12-09, final deployment `01f1f3b40afd1378975bcdd10b16c0d6`)
| Suite | Result |
|---|---|
| Offline pytest (`scripts/py.sh python -m pytest tests -q`) | **82 passed** — generator (limits, determinism, planted scenarios, sign convention, SQL escaping, comments), rules (every severity/alert path, disabled rule, threshold edit, escalation levels), digest (four sections, no top/bottom overlap, WoW entered/exited, regional redaction, Teams card < 28 KB, email), medallion SQL, mapping ↔ columns, API contract with every store down (23 GET endpoints → 200 envelope), writes fail loudly (400/403/409/503), view-as only for admins, last-admin guard, agent tokens (bindings, tamper, expiry), grounding + proposal rules, triage transitions, SLA clock, shipped snapshot fallback |
| vitest (`cd frontend && npm test`) | **103 passed** in 18 files (Adaptive Card renderer, Weekly Update + drawer, redaction, History + WoW, Chat polling + re-run badge, Mapping exports, Pipelines permissions + 409, Alerting reason, Admin last-admin, SourcePill, ER explorer levels/exports/adapter/layout) |
| Live API check (`tests/live_check.py`) | **27/27 PASS** — `/` HTML + every GET the UI calls answers 200 from lakebase / warehouse / live (never synthetic), incl. the Regional Lead view |
| Playwright on the deployed app (`tests/ui/e2e.py --agent`) | **19/19 PASS** — 9 pages + history detail render with no app console/page errors; acknowledge in the channel drawer → `watch_item_event` row; Explain with AI (6 evidence chips) → proposal confirmed through the governed triage path; Genie chat answer with 10 rows; Teams Adaptive Card rendered from the outbox; rule edit with reason → `rule_change`; role grant → `access_audit`; view-as Regional Lead APAC filtered + redacted |
| Run now from the deployed app (`tests/ui/e2e.py --run-job`) | **PASS** — job run `63754225529130` (trigger APP_RUN_NOW, requested by the signed-in user, 2 min 18 s) published `dg-2026-w49-63754225529130` and the Teams card `msg-140ab86ae8b6` (SIMULATED) in the outbox |
| Row counts (`scripts/row_counts.py`) | 22 UC + 13 Lakebase tables, all within 1–100 |
| `grep -rn "TODO\|FIXME\|mock"` over app, src, frontend/src, scripts, tests | 0 matches |

Screenshots: `docs/screenshots/01-how-it-works.png` … `18-view-as-regional-lead-apac.png`.

## 7. Found and fixed
| # | Found | Fix |
|---|---|---|
| 1 | Items upgraded from MEDIUM to HIGH escalated at once because the SLA clock started at first sighting (seen live: a contract at 28 days jumped straight to level 2) | `watch_item.sla_started_at` set when an item first reaches HIGH/CRITICAL; escalation and the ack-due date use it; history re-published |
| 2 | Regional view note lower-cased the region ("filtered to apac") — `str.capitalize()` | capitalise the first letter only (caught by pytest) |
| 3 | Markdown export failed: the Global MDM system had no `objects` list | added to `mapping.yml` (caught by pytest) |
| 4 | Pipelines listed tasks alphabetically | DAG (topological) order; run tasks by start time |
| 5 | Backfill runs showed no digest link (join keyed on the app-started `job_run` only) and every run showed "run now" | join on `coalesce(job_run.run_id, digest.run_id)`; trigger label from the job parameter (APP_RUN_NOW / BACKFILL / SCHEDULE) |
| 6 | `fastapi==0.115.0` not on the PyPI proxy (only the newest ~98 versions) | pinned fastapi 0.165.1 / uvicorn 0.55.0 (as the reference app) |
| 7 | e2e opened the outbox card by text and matched a non-row element | select via the outbox filters + table row |
| 8 | The UI's screen-reader text made the whole document scrollable so `scrollIntoView` shifted the shell (frontend QA) | `<main>` is `position: relative`; Chat scrolls `<main>` itself |

## 8. Known limitations / simulated
- **Teams and email are SIMULATED** (no webhook/SMTP in the demo workspace): every card/email is stored in the outbox
  and rendered in-app; setting `TEAMS_WEBHOOK_URL` (app) / `--teams-webhook-secret scope/key` (job) or `SMTP_*` +
  `DIGEST_EMAIL_TO` switches the adapters to LIVE without code changes.
- **Source extraction is represented by the bronze tables** (synthetic, ≤ 100 rows each); the mapping docs name the real
  extraction paths (SuiteQL, Synapse Link, MDM views).
- **History digests W46–W48 were produced by real job runs with `trigger=BACKFILL`** and a publish time of the Monday
  after each week; escalations of their unacknowledged items are computed against that time and then the real clock.
- **Agent durability:** runs persisted in Lakebase + polling instead of the Agent Bricks durable runtime.
- **Region scoping in chat** is by instruction + post-filtering rows on a `region` column; Genie itself runs with the
  app SP's data access.
- **TypeScript 7.1.1-rc**: the npm proxy serves no released 7.0.x.
