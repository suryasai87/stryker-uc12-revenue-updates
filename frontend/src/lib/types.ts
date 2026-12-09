// stryker-uc12-revenue-updates — TypeScript mirror of every API shape (CONTRACT.md §API). Backend responses MUST match.
//
// Every READ endpoint answers 200 with an Envelope<T>. `source` says which tier produced the data:
//   "lakebase"  operational state (digests, watch items, outbox, roles…) read from Lakebase Postgres
//   "warehouse" Unity Catalog gold/silver read through the SQL warehouse (or a digest assembled live from gold)
//   "live"      Databricks REST (jobs, Genie, apps) answered directly
//   "synthetic" degraded: the labelled snapshot shipped with the app (show the amber pill + degraded_reason)
// WRITE endpoints answer 200 with the documented body, or an ApiError with status 400/403/404/409/503.

export type Source = "lakebase" | "warehouse" | "live" | "synthetic";

export interface Envelope<T> {
  source: Source;
  as_of: string | null; // ISO timestamp of the data (null when unknown)
  data: T;
  degraded_reason?: string | null; // set when source === "synthetic" or a tier was skipped
}

export interface ApiError {
  detail: string;
  code: string; // "reason_required" | "forbidden" | "stale" | "not_found" | "store_unavailable" | "validation" | "conflict" | ...
}

// ───────────────────────────── identity / roles ─────────────────────────────
export type Role = "ADMIN" | "DIVISION_HEAD" | "REGIONAL_LEAD" | "COMPLIANCE" | "REVOPS" | "VIEWER";
export type Region = "Americas" | "EEMEA" | "APAC";
export const REGIONS: Region[] = ["Americas", "EEMEA", "APAC"];

export interface Permissions {
  run_job: boolean;               // "Run now" on the weekly job
  edit_rules: boolean;            // alert rules + digest settings (with reason)
  triage_sections: Section[];     // watch-item sections this view may act on
  see_compliance_details: boolean;
  admin: boolean;                 // Admin page (roles, audit, resend)
  regions: Region[];              // regions visible in this view (a REGIONAL_LEAD sees one)
}

export interface Me {
  email: string;
  display_name: string;
  real_roles: { role: Role; region: Region | null }[];
  is_admin: boolean;              // real admin (may use view-as)
  effective: { role: Role; region: Region | null }; // after view-as
  view_as: { role: Role; region: Region | null } | null;
  permissions: Permissions;
}
// View-as: admins send header  X-View-As: "<ROLE>" or "REGIONAL_LEAD:<Region>"  (frontend keeps it in localStorage)

// ───────────────────────────── digest ─────────────────────────────
export type Section = "TOP" | "BOTTOM" | "ZERO_NEGATIVE" | "CONTRACT" | "COMPLIANCE";
export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFO";
export type WatchStatus = "NEW" | "ACKNOWLEDGED" | "ASSIGNED" | "ESCALATED" | "DISMISSED" | "RESOLVED";

export interface DigestItem {
  item_key: string;               // e.g. "TOP:Americas:GCH-1004" / "COMPLIANCE:GCH-3012" (stable across weeks)
  section: Section;
  region: Region;
  sub_region: string;
  country: string;                // ISO2
  country_name: string;
  rank: number | null;            // rank in region by rolling net revenue (1 = highest); null for non-ranked rows
  prev_rank: number | null;       // rank in the previous digest (null = was not ranked / new)
  golden_channel_id: string;
  channel_name: string;
  channel_type: string;           // Distributor | Dealer | Agent | GPO | IDN | Tender agent
  net_usd: number;                // rolling-window net revenue (invoices − credit memos) in USD
  week_net_usd: number;           // net revenue in the as-of week
  invoice_usd: number;
  credit_usd: number;             // credit memos, as a positive number
  prev_net_usd: number | null;    // same channel in the previous digest
  source_systems: string[];       // ["NETSUITE","D365"] — >1 means the MDM crosswalk consolidated duplicates
  flag: string | null;            // ZERO | NEGATIVE | EXPIRING | EXPIRED_SELLING | OPEN_CASE | MDM_BLOCK_NOT_IN_ERP | LEGAL_REVIEW
  severity: Severity | null;
  detail: string;                 // one-line explanation (REDACTED text for views without compliance detail)
  contract_id: string | null;
  contract_type: string | null;
  contract_end_date: string | null; // YYYY-MM-DD
  days_to_end: number | null;     // negative = already expired
  auto_renew: boolean | null;
  case_count: number | null;
  max_case_severity: string | null;
  case_types: string[] | null;    // REDACTED → null for views without compliance detail
  restricts_sales: boolean | null;
  redacted: boolean;              // true when compliance detail was removed for this view
  watch_item_id: string | null;   // tracked watch item (ZERO_NEGATIVE / CONTRACT / COMPLIANCE)
  watch_status: WatchStatus | null;
}

export interface RegionSummary {
  region: Region;
  net_usd: number;
  week_net_usd: number;
  prev_net_usd: number | null;
  wow_pct: number | null;         // (net − prev) / |prev| × 100
  selling_channels: number;
  active_channels: number;
  zero_count: number;
  negative_count: number;
  expiring_count: number;
  compliance_count: number;
}

export interface DigestSummary {
  total_net_usd: number;
  week_net_usd: number;
  prev_total_net_usd: number | null;
  wow_pct: number | null;
  active_channels: number;
  selling_channels: number;
  zero_count: number;
  negative_count: number;
  expiring_count: number;
  compliance_count: number;
  revenue_at_risk_usd: number;    // rolling revenue through channels with open HIGH/CRITICAL compliance matters
  consolidated_channels: number;  // golden channels fed by >1 source record (cross-ERP duplicates resolved)
  regions: RegionSummary[];
}

export interface WowMove {
  region: Region;
  golden_channel_id: string;
  channel_name: string;
  rank: number | null;
  prev_rank: number | null;
  net_usd: number | null;
  prev_net_usd: number | null;
}

export interface WowChanges {
  prev_digest_id: string | null;
  prev_iso_week: string | null;
  top_entered: WowMove[];         // entered a region's top N this week
  top_exited: WowMove[];          // left a region's top N this week
  rank_moves: WowMove[];          // |rank − prev_rank| ≥ 3 inside the ranked set
  new_watch: { item_key: string; section: Section; region: Region; channel_name: string; flag: string | null }[];
  resolved_watch: { item_key: string; section: Section; region: Region; channel_name: string; flag: string | null }[];
  headline: string[];             // 3–6 generated plain-language bullets ("APAC net revenue +4.2% WoW", …)
}

export interface DqCheck {
  check_id: string;
  layer: "bronze" | "silver" | "gold";
  table_name: string;
  rule: string;
  status: "PASS" | "WARN" | "FAIL";
  failed_rows: number;
  detail: string;
}

export interface DigestDq {
  unmapped_usd: number;
  unmapped_lines: number;
  excluded_lines: number;
  exceptions: { reason: string; source_system: string; source_doc: string; amount_usd: number | null; detail: string }[];
  checks_passed: number;
  checks_warn: number;
  checks_failed: number;
}

export interface DigestSettings {
  top_n: number;
  bottom_n: number;
  rolling_weeks: number;
  contract_horizon_days: number;
}

export interface Digest {
  digest_id: string;
  run_id: number | null;          // Databricks job run that produced it
  run_url: string | null;
  as_of_week_end: string;         // YYYY-MM-DD (Sunday)
  iso_week: string;               // "2026-W49"
  week_label: string;             // "Week 49 · 30 Nov – 6 Dec 2026"
  window_start: string;
  window_end: string;
  trigger: "SCHEDULE" | "APP_RUN_NOW" | "BACKFILL" | "MANUAL" | "LIVE_FROM_GOLD";
  requested_by: string | null;
  published_at: string;           // ISO timestamp
  is_current: boolean;
  settings: DigestSettings;
  summary: DigestSummary;
  sections: {
    top: Record<Region, DigestItem[]>;
    bottom: Record<Region, DigestItem[]>;
    zero_negative: DigestItem[];
    contracts: DigestItem[];
    compliance: DigestItem[];
  };
  wow: WowChanges;
  dq: DigestDq;
  outbox_message_ids: string[];   // Teams card / email / alerts produced by this digest
  view_note: string | null;       // e.g. "Filtered to APAC for the Regional Lead view; compliance details restricted"
}

export interface DigestListItem {
  digest_id: string;
  run_id: number | null;
  iso_week: string;
  week_label: string;
  as_of_week_end: string;
  trigger: Digest["trigger"];
  requested_by: string | null;
  published_at: string;
  is_current: boolean;
  summary: DigestSummary;
  wow_headline: string[];
  top_entered: number;
  top_exited: number;
  new_watch: number;
  resolved_watch: number;
}

// ───────────────────────────── channel drill-down (UC via warehouse) ─────────────────────────────
export interface ChannelDetail {
  channel: {
    golden_channel_id: string; channel_name: string; channel_type: string; region: Region; sub_region: string;
    country: string; country_name: string; lifecycle_status: string; legal_status: string; compliance_tier: string;
    survivorship_source: string; survivorship_rule: string; data_steward: string; record_version: number;
  };
  weekly: { week_start: string; iso_week: string; net_usd: number; invoice_usd: number; credit_usd: number }[];
  lines: {
    line_id: string; source_system: string; source_doc: string; doc_type: "INVOICE" | "CREDIT_MEMO"; doc_date: string;
    iso_week: string; item_code: string; item_description: string; franchise: string; quantity: number;
    currency: string; amount_local: number; fx_rate_to_usd: number; amount_usd: number; source_customer_key: string;
  }[];
  xref: { source_system: string; source_key: string; source_name: string; source_legal_entity: string; match_method: string; match_score: number; is_survivor: boolean; xref_status: string }[];
  contracts: { contract_id: string; contract_type: string; franchise_scope: string; start_date: string; end_date: string; auto_renew: boolean; contract_status: string; notice_period_days: number; days_to_end: number | null }[];
  compliance: { case_id: string; case_type: string | null; severity: string; case_status: string; opened_date: string; target_close_date: string | null; owner_function: string; restricts_sales: boolean; summary: string | null; redacted: boolean }[];
  watch_items: WatchItem[];
}

// ───────────────────────────── watch items (governed triage) ─────────────────────────────
export interface WatchItem {
  item_id: string;
  item_key: string;
  section: Section;
  rule_id: string | null;
  golden_channel_id: string;
  channel_name: string;
  region: Region;
  severity: Severity;
  title: string;
  detail: string;                 // redacted for views without compliance detail
  status: WatchStatus;
  owner: string | null;
  escalation_level: number;       // 0 = none, 1 = Regional Lead, 2 = Division Head, 3 = Chief Compliance Officer
  escalation_target: string | null;
  first_seen_digest: string;
  last_seen_digest: string;
  first_seen_at: string;
  last_seen_at: string;
  ack_due_at: string | null;      // first_seen_at + rule SLA (escalates when passed and still NEW/ESCALATED)
  sla_breached: boolean;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  resolved_at: string | null;
  note: string | null;
  can_act: boolean;               // whether the current view may act on it
}

export interface WatchItemEvent {
  event_id: string;
  item_id: string;
  at: string;
  actor: string;                  // user email, "weekly-job" or "escalation-sweep"
  event_type: "CREATED" | "ACKNOWLEDGED" | "ASSIGNED" | "DISMISSED" | "ESCALATED" | "REOPENED" | "AUTO_RESOLVED" | "RESOLVED";
  from_status: WatchStatus | null;
  to_status: WatchStatus | null;
  reason: string | null;
  source: "job" | "app" | "agent_proposal" | "sweep";
}

export type WatchAction = "ACKNOWLEDGE" | "ASSIGN" | "DISMISS" | "ESCALATE" | "REOPEN" | "RESOLVE";
// POST /api/watch-items/{item_id}/action  body: WatchActionRequest → 200 {item: WatchItem, event: WatchItemEvent}
//   400 reason_required (DISMISS / ESCALATE / REOPEN / RESOLVE need a reason ≥ 5 chars; ASSIGN needs owner)
//   403 forbidden (view may not act on this section/region) · 404 · 409 stale (expected_status ≠ current) · 503
export interface WatchActionRequest {
  action: WatchAction;
  reason?: string;
  owner?: string;
  expected_status?: WatchStatus;
}

// ───────────────────────────── chat (Genie) ─────────────────────────────
export interface ChatMessage {
  message_id: string;
  thread_id: string;
  at: string;
  actor: string;
  question: string;
  status: "RUNNING" | "COMPLETED" | "FAILED";
  answer_text: string | null;
  sql: string | null;
  columns: string[];
  rows: (string | number | null)[][]; // ≤ 50 rows
  row_count: number;
  source: "genie" | "warehouse_rerun" | null; // warehouse_rerun = Genie's SQL re-executed because its data_array was empty
  genie_conversation_id: string | null;
  error: string | null;
  view_note: string | null;       // e.g. "Rows filtered to APAC for the Regional Lead view"
}
// POST /api/chat/ask {question, thread_id?} → 200 {message: ChatMessage}  (status RUNNING; poll GET /api/chat/messages/{id})
// GET  /api/chat/threads → Envelope<{thread_id, title, last_at, messages: number}[]>
// GET  /api/chat/threads/{thread_id} → Envelope<ChatMessage[]>
// GET  /api/chat/suggestions → Envelope<{genie_space_id: string | null, genie_url: string | null, questions: string[]}>

// ───────────────────────────── agent: explain a digest item ─────────────────────────────
export interface AgentStep {
  at: string;
  kind: "stage" | "tool" | "model" | "validation" | "repair";
  label: string;                  // "Checking governed revenue lines", "get_channel_lines(GCH-1004)"
  ok: boolean;
}
export interface AgentProposal {
  action: WatchAction;            // only ACKNOWLEDGE | ESCALATE | ASSIGN are ever proposed
  item_id: string;
  reason: string;
  owner: string | null;
  confirmation_token: string;     // HMAC-signed, one use, bound to actor + item + status
  expires_at: string;
}
export interface AgentResult {
  summary: string;
  drivers: { text: string; evidence_ids: string[] }[]; // evidence ids are line_ids / contract_ids / case_ids the tools returned
  follow_ups: string[];           // ≤ 4 suggested chat questions
  proposal: AgentProposal | null;
  grounded_ids: string[];
}
export interface AgentRun {
  run_id: string;
  item_key: string;
  digest_id: string;
  status: "RUNNING" | "COMPLETED" | "FAILED";
  steps: AgentStep[];
  result: AgentResult | null;
  error: string | null;
  model: string;
  created_at: string;
  finished_at: string | null;
}
// POST /api/agent/explain {digest_id, item_key} → 200 {run: AgentRun} (RUNNING; poll GET /api/agent/runs/{run_id} → Envelope<AgentRun>)
// POST /api/agent/runs/{run_id}/confirm {confirmation_token, idempotency_key} → 200 {item: WatchItem, replayed: boolean}
//   400 invalid/expired token · 403 · 409 stale/used

// ───────────────────────────── mapping docs ─────────────────────────────
export interface MappingRow {
  mapping_id: string;             // "M-NS-012"
  source_system: "Oracle NetSuite" | "Microsoft Dynamics 365 F&O" | "Global MDM";
  source_table: string;           // native object, e.g. "transactionLine", "CustInvoiceTrans", "channel_golden"
  source_field: string;
  source_type: string;
  bronze_table: string;
  bronze_column: string;
  target_layer: "silver" | "gold";
  target_table: string;
  target_column: string;
  target_type: string;
  transformation: string;
  dq_check: string;
}
export interface MappingDoc {
  systems: { name: string; role: string; extraction: string; objects: string[]; cadence: string }[];
  rows: MappingRow[];
  validated: { checked: number; missing: string[] } | null; // targets checked against the live UC tables
}
// GET /api/mapping → Envelope<MappingDoc>; GET /api/mapping/export.csv and /api/mapping/export.md → file downloads

// ───────────────────────────── pipelines ─────────────────────────────
export interface JobTask { task_key: string; depends_on: string[]; description: string; kind: string }
export interface JobRunTask { task_key: string; state: string; result_state: string | null; start_time: string | null; duration_s: number | null }
export interface JobRun {
  run_id: number;
  state: string;                  // PENDING | QUEUED | RUNNING | TERMINATING | TERMINATED | SKIPPED | INTERNAL_ERROR
  result_state: string | null;    // SUCCESS | FAILED | CANCELED | ...
  trigger: string;                // ONE_TIME (run now) | PERIODIC (schedule) | ...
  as_of_week: string | null;
  requested_by: string | null;    // known for runs started from the app
  start_time: string | null;
  end_time: string | null;
  duration_s: number | null;
  url: string | null;
  digest_id: string | null;
  tasks: JobRunTask[];
}
export interface PipelinesInfo {
  job: {
    job_id: number | null; name: string; url: string | null;
    schedule: { cron: string; timezone: string; pause_status: string; description: string } | null;
    tasks: JobTask[]; compute: string;
  };
  runs: JobRun[];
  dq_checks: DqCheck[];
  tables: { name: string; layer: string; rows: number | null; comment: string }[];
}
// POST /api/pipelines/run {as_of_week?: "auto" | "YYYY-MM-DD"} → 200 {run: JobRun}  · 403 · 409 conflict (a run is active) · 503
// GET  /api/pipelines/runs/{run_id} → Envelope<JobRun>

// ───────────────────────────── alerting ─────────────────────────────
export interface AlertRule {
  rule_id: string;
  name: string;
  description: string;
  section: Section;
  enabled: boolean;
  severity: Severity;
  threshold_value: number | null;
  threshold_unit: string | null;  // "USD" | "days" | "count"
  channels: string[];             // ["teams:division-head", "teams:compliance", "email:division-head"]
  ack_sla_hours: number;
  escalation_path: string[];      // ["Regional Lead", "Division Head", "Chief Compliance Officer"]
  version: number;
  updated_by: string | null;
  updated_at: string | null;
}
export interface DigestSetting {
  key: keyof DigestSettings;
  value: number;
  unit: string;
  description: string;
  min_value: number;
  max_value: number;
  version: number;
  updated_by: string | null;
  updated_at: string | null;
}
export interface RuleChange {
  change_id: string; at: string; actor: string; target: "rule" | "setting"; key: string;
  old_value: unknown; new_value: unknown; reason: string;
}
export interface AlertingInfo {
  rules: AlertRule[];
  settings: DigestSetting[];
  adapters: { teams: { configured: boolean; mode: "LIVE" | "SIMULATED"; target: string }; email: { configured: boolean; mode: "LIVE" | "SIMULATED"; target: string } };
  card_schema: { version: string; elements: { type: string; purpose: string }[]; sample: unknown | null };
  escalation_matrix: { level: number; target: string; when: string }[];
}
// PUT /api/alerting/rules/{rule_id} {enabled?, threshold_value?, severity?, ack_sla_hours?, reason, expected_version} → 200 {rule}
// PUT /api/alerting/settings/{key} {value, reason, expected_version} → 200 {setting}
//   400 reason_required / out of range · 403 · 409 stale version
// GET /api/alerting/history → Envelope<RuleChange[]>

export interface OutboxMessage {
  message_id: string;
  created_at: string;
  digest_id: string | null;
  item_id: string | null;
  kind: "WEEKLY_DIGEST" | "ALERT" | "ESCALATION";
  channel: "teams" | "email";
  target: string;
  subject: string;
  status: "SIMULATED" | "SENT" | "FAILED" | "PENDING";
  attempts: number;
  last_error: string | null;
  sent_at: string | null;
  payload?: unknown;              // only on GET /api/outbox/{id}: Teams webhook body {type:"message", attachments:[{contentType:"application/vnd.microsoft.card.adaptive", content: AdaptiveCard}]} or email {to, subject, text, html}
}
// GET /api/outbox?kind=&channel= → Envelope<OutboxMessage[]> (newest first, no payload)
// GET /api/outbox/{id} → Envelope<OutboxMessage> (with payload)
// POST /api/outbox/{id}/resend (admin) → 200 {message}

// Adaptive Card subset produced by the backend (render these; show unknown element types as a small JSON preview):
export type AcElement =
  | { type: "TextBlock"; text: string; size?: "Small" | "Default" | "Medium" | "Large" | "ExtraLarge"; weight?: "Lighter" | "Default" | "Bolder"; color?: "Default" | "Accent" | "Good" | "Warning" | "Attention" | "Light" | "Dark"; isSubtle?: boolean; wrap?: boolean; spacing?: string; separator?: boolean }
  | { type: "FactSet"; facts: { title: string; value: string }[]; spacing?: string; separator?: boolean }
  | { type: "ColumnSet"; columns: { type: "Column"; width?: string | number; items: AcElement[] }[]; spacing?: string; separator?: boolean; style?: string }
  | { type: "Container"; items: AcElement[]; style?: "default" | "emphasis" | "good" | "attention" | "warning" | "accent"; spacing?: string; separator?: boolean; bleed?: boolean }
  | { type: "ActionSet"; actions: AcAction[] };
export interface AcAction { type: "Action.OpenUrl"; title: string; url: string }
export interface AdaptiveCard { type: "AdaptiveCard"; version: string; body: AcElement[]; actions?: AcAction[]; $schema?: string; msteams?: { width?: string } }

// ───────────────────────────── platform / admin ─────────────────────────────
export interface ResourceGroup { title: string; items: { label: string; value: string; url: string | null }[] }
// GET /api/platform/resources → Envelope<{groups: ResourceGroup[]}>

export interface Health {
  status: "ok" | "degraded";
  version: string;
  app_name: string;
  lakebase: { ok: boolean; latency_ms: number | null; error: string | null; schema: string; migrations: string };
  warehouse: { ok: boolean; latency_ms: number | null; error: string | null };
  genie: { configured: boolean; space_id: string | null };
  llm: { endpoint: string };
  job: { configured: boolean; job_id: number | null };
}
// GET /api/health → Health (not enveloped)

export interface RoleGrant { email: string; role: Role; region: Region | null; granted_by: string; granted_at: string; bootstrap?: boolean }
export interface AccessAudit { audit_id: string; at: string; actor: string; action: "GRANT" | "REVOKE"; target_email: string; role: Role; region: Region | null; reason: string }
// GET    /api/admin/grants → Envelope<RoleGrant[]>   (includes bootstrap admins from env, flagged bootstrap: true)
// POST   /api/admin/grants {email, role, region?, reason} → 200 {grant}     400 / 403 / 409 duplicate
// POST   /api/admin/grants/revoke {email, role, reason} → 200 {revoked: true}  409 last_admin
// GET    /api/admin/audit → Envelope<AccessAudit[]>
// POST   /api/admin/reset-triage {reason} (admin) → 200 {reset: number}  — demo reset of watch-item triage to NEW

// ───────────────────────────── data model (ER explorer) ─────────────────────────────
// GET /api/data-model → Envelope<DataModelPayload> — consumed by modules/datamodel/adapter.ts (toErModel)
export interface DataModelPayload {
  catalog: string;
  schemas: { name: string; comment: string; full_name: string; layer?: string }[];
  tables: { name: string; schema: string; layer: "bronze" | "silver" | "gold" | "lakebase_app"; comment: string; row_count: number | null; primary_key: string[]; domain: string; full_name: string; columns: { name: string; type: string; comment: string; nullable: boolean | null }[] }[];
  domains: { name: string; description: string; tables: string[] }[];
  relationships: { from: string; to: string; label: string }[]; // "schema.table.col" → "schema.table.col"
  primary_keys: Record<string, string[]>;
  architecture: { title: string; boundary: string; nodes: { id: string; label: string; kind: "external" | "uc" | "lakebase" | "app" | "genie" | "consumer"; lane?: string; sublabel?: string; col?: number; row?: number; targets?: string[]; summary?: string; facts?: { label: string; value: string }[] }[]; edges: { from: string; to: string; label: string }[] };
}
