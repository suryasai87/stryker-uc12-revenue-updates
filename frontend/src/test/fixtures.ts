// Realistic, fictional fixtures for the page tests: three regions, Stryker-style channel names, golden ids GCH-xxxx.
// Shapes follow src/lib/types.ts exactly (the backend contract).
import type {
  AccessAudit, AdaptiveCard, AgentRun, AlertingInfo, ChannelDetail, ChatMessage, Digest, DigestItem, DigestListItem,
  Health, JobRun, MappingDoc, Me, OutboxMessage, PipelinesInfo, Region, ResourceGroup, RoleGrant, RuleChange, WatchItem,
  WatchItemEvent,
} from "../lib/types";

// ───────────────────────────── identity ─────────────────────────────
export const ADMIN_ME: Me = {
  email: "dana.whitfield@example.com",
  display_name: "Dana Whitfield",
  real_roles: [{ role: "ADMIN", region: null }],
  is_admin: true,
  effective: { role: "ADMIN", region: null },
  view_as: null,
  permissions: {
    run_job: true, edit_rules: true, triage_sections: ["TOP", "BOTTOM", "ZERO_NEGATIVE", "CONTRACT", "COMPLIANCE"],
    see_compliance_details: true, admin: true, regions: ["Americas", "EEMEA", "APAC"],
  },
};

export const DIVISION_HEAD_ME: Me = {
  ...ADMIN_ME,
  email: "morgan.reyes@example.com",
  display_name: "Morgan Reyes",
  real_roles: [{ role: "DIVISION_HEAD", region: null }],
  is_admin: false,
  effective: { role: "DIVISION_HEAD", region: null },
  permissions: { ...ADMIN_ME.permissions, admin: false },
};

export const VIEWER_ME: Me = {
  email: "sam.okafor@example.com",
  display_name: "Sam Okafor",
  real_roles: [],
  is_admin: false,
  effective: { role: "VIEWER", region: null },
  view_as: null,
  permissions: { run_job: false, edit_rules: false, triage_sections: [], see_compliance_details: false, admin: false, regions: ["Americas", "EEMEA", "APAC"] },
};

export const APAC_LEAD_ME: Me = {
  ...ADMIN_ME,
  effective: { role: "REGIONAL_LEAD", region: "APAC" },
  view_as: { role: "REGIONAL_LEAD", region: "APAC" },
  permissions: { run_job: false, edit_rules: false, triage_sections: ["ZERO_NEGATIVE", "CONTRACT"], see_compliance_details: false, admin: false, regions: ["APAC"] },
};

// ───────────────────────────── digest items ─────────────────────────────
const COUNTRY: Record<Region, { sub: string; iso: string; name: string }[]> = {
  Americas: [{ sub: "North America", iso: "US", name: "United States" }, { sub: "North America", iso: "CA", name: "Canada" }, { sub: "Latin America", iso: "BR", name: "Brazil" }],
  EEMEA: [{ sub: "Western Europe", iso: "DE", name: "Germany" }, { sub: "Western Europe", iso: "FR", name: "France" }, { sub: "Middle East & Africa", iso: "AE", name: "United Arab Emirates" }],
  APAC: [{ sub: "ANZ", iso: "AU", name: "Australia" }, { sub: "Japan", iso: "JP", name: "Japan" }, { sub: "Southeast Asia", iso: "SG", name: "Singapore" }],
};

export function item(over: Partial<DigestItem> & Pick<DigestItem, "golden_channel_id" | "channel_name" | "region" | "section">): DigestItem {
  const c = COUNTRY[over.region][0];
  return {
    item_key: `${over.section}:${over.region}:${over.golden_channel_id}`,
    sub_region: c.sub, country: c.iso, country_name: c.name,
    rank: null, prev_rank: null, channel_type: "Distributor",
    net_usd: 0, week_net_usd: 0, invoice_usd: 0, credit_usd: 0, prev_net_usd: null,
    source_systems: ["NETSUITE"], flag: null, severity: null, detail: "",
    contract_id: null, contract_type: null, contract_end_date: null, days_to_end: null, auto_renew: null,
    case_count: null, max_case_severity: null, case_types: null, restricts_sales: null, redacted: false,
    watch_item_id: null, watch_status: null,
    ...over,
  };
}

const top = (region: Region, rows: [string, string, number, number | null, string[], string?][]): DigestItem[] =>
  rows.map(([id, name, net, prev, systems, type], i) => item({
    section: "TOP", region, golden_channel_id: id, channel_name: name, rank: i + 1, prev_rank: prev, net_usd: net,
    week_net_usd: Math.round(net / 13), invoice_usd: Math.round(net * 1.04), credit_usd: Math.round(net * 0.04),
    prev_net_usd: prev === null ? null : Math.round(net * 0.97), source_systems: systems, channel_type: type ?? "Distributor",
    country: COUNTRY[region][i % 3].iso, country_name: COUNTRY[region][i % 3].name, sub_region: COUNTRY[region][i % 3].sub,
  }));

const bottom = (region: Region, rows: [string, string, number, number | null][]): DigestItem[] =>
  rows.map(([id, name, net, rank], i) => item({
    section: "BOTTOM", region, golden_channel_id: id, channel_name: name, rank: rank, prev_rank: rank === null ? null : rank - 1, net_usd: net,
    week_net_usd: Math.round(net / 13), invoice_usd: net + 1200, credit_usd: 1200, source_systems: ["D365"], channel_type: i % 2 ? "Dealer" : "Agent",
  }));

export const DIGEST_CURRENT: Digest = {
  digest_id: "dg-2026-W49",
  run_id: 918273645,
  run_url: "https://example.cloud.databricks.com/jobs/4411/runs/918273645",
  as_of_week_end: "2026-12-06",
  iso_week: "2026-W49",
  week_label: "Week 49 · 30 Nov – 6 Dec 2026",
  window_start: "2026-09-07",
  window_end: "2026-12-06",
  trigger: "SCHEDULE",
  requested_by: null,
  published_at: "2026-12-07T07:12:00Z",
  is_current: true,
  settings: { top_n: 10, bottom_n: 10, rolling_weeks: 13, contract_horizon_days: 90 },
  summary: {
    total_net_usd: 48_620_000, week_net_usd: 3_910_000, prev_total_net_usd: 47_300_000, wow_pct: 2.8,
    active_channels: 96, selling_channels: 88, zero_count: 3, negative_count: 2, expiring_count: 4, compliance_count: 3,
    revenue_at_risk_usd: 1_870_000, consolidated_channels: 11,
    regions: [
      { region: "Americas", net_usd: 24_100_000, week_net_usd: 1_950_000, prev_net_usd: 23_700_000, wow_pct: 1.7, selling_channels: 40, active_channels: 43, zero_count: 1, negative_count: 1, expiring_count: 2, compliance_count: 1 },
      { region: "EEMEA", net_usd: 14_900_000, week_net_usd: 1_180_000, prev_net_usd: 14_700_000, wow_pct: 1.4, selling_channels: 27, active_channels: 30, zero_count: 1, negative_count: 1, expiring_count: 1, compliance_count: 1 },
      { region: "APAC", net_usd: 9_620_000, week_net_usd: 780_000, prev_net_usd: 8_900_000, wow_pct: 8.1, selling_channels: 21, active_channels: 23, zero_count: 1, negative_count: 0, expiring_count: 1, compliance_count: 1 },
    ],
  },
  sections: {
    top: {
      Americas: top("Americas", [
        ["GCH-1004", "Cardinal Ridge Medical Distribution", 3_420_000, 1, ["NETSUITE", "D365"], "IDN"],
        ["GCH-1017", "Lakeshore Orthopedic Partners", 2_910_000, 4, ["NETSUITE"]],
        ["GCH-1022", "Pioneer Surgical Supply Co.", 2_480_000, 2, ["D365"], "GPO"],
        ["GCH-1031", "Andes Medical Logistica Ltda", 1_960_000, null, ["NETSUITE"]],
      ]),
      EEMEA: top("EEMEA", [
        ["GCH-2003", "Rheinwerk Medizintechnik GmbH", 2_760_000, 1, ["D365"]],
        ["GCH-2011", "Lumière Chirurgie SAS", 2_150_000, 3, ["D365", "NETSUITE"], "Tender agent"],
        ["GCH-2019", "Gulf Crescent Healthcare Trading LLC", 1_640_000, 2, ["NETSUITE"], "Agent"],
      ]),
      APAC: top("APAC", [
        ["GCH-3001", "Meridian Surgical Supply Pty Ltd", 2_330_000, 2, ["NETSUITE"]],
        ["GCH-3008", "Sakura Ortho Trading K.K.", 1_870_000, 1, ["D365"], "Dealer"],
        ["GCH-3012", "Straits MedTech Distributors Pte Ltd", 1_220_000, 6, ["NETSUITE", "D365"]],
      ]),
    },
    bottom: {
      Americas: bottom("Americas", [["GCH-1088", "Prairie Valley Surgical LLC", 18_400, 39], ["GCH-1092", "Coastal Bend Medical Agency", 9_600, 40]]),
      EEMEA: bottom("EEMEA", [["GCH-2071", "Adriatic Ortho d.o.o.", 12_300, 26], ["GCH-2077", "Nordlys Medical AS", 6_100, 27]]),
      APAC: bottom("APAC", [["GCH-3066", "Kiwi Theatre Supplies Ltd", 7_900, 20]]),
    },
    zero_negative: [
      item({ section: "ZERO_NEGATIVE", region: "Americas", golden_channel_id: "GCH-1095", channel_name: "Bluebonnet Surgical Group", flag: "NEGATIVE", severity: "HIGH",
        net_usd: -42_800, invoice_usd: 61_200, credit_usd: 104_000, source_systems: ["NETSUITE"], detail: "Credit memos exceed invoices over 13 weeks (returns of recalled instrument trays)",
        watch_item_id: "wi-101", watch_status: "NEW" }),
      item({ section: "ZERO_NEGATIVE", region: "EEMEA", golden_channel_id: "GCH-2080", channel_name: "Balkan Medical Agency SRL", flag: "ZERO", severity: "MEDIUM",
        net_usd: 0, invoice_usd: 0, credit_usd: 0, source_systems: ["D365"], detail: "Active in MDM, no invoices in 13 weeks", watch_item_id: "wi-102", watch_status: "ACKNOWLEDGED" }),
      item({ section: "ZERO_NEGATIVE", region: "APAC", golden_channel_id: "GCH-3070", channel_name: "Pacific Rim Hospital Supplies Ltd", flag: "ZERO", severity: "MEDIUM",
        net_usd: 0, invoice_usd: 0, credit_usd: 0, source_systems: ["NETSUITE"], detail: "Active in MDM, no invoices in 13 weeks", watch_item_id: "wi-103", watch_status: "NEW" }),
    ],
    contracts: [
      item({ section: "CONTRACT", region: "Americas", golden_channel_id: "GCH-1017", channel_name: "Lakeshore Orthopedic Partners", flag: "EXPIRING", severity: "HIGH",
        net_usd: 2_910_000, contract_id: "CT-88120", contract_type: "Distribution agreement", contract_end_date: "2027-01-14", days_to_end: 39, auto_renew: false,
        detail: "Distribution agreement ends in 39 days, no auto-renew", watch_item_id: "wi-201", watch_status: "ASSIGNED" }),
      item({ section: "CONTRACT", region: "EEMEA", golden_channel_id: "GCH-2019", channel_name: "Gulf Crescent Healthcare Trading LLC", flag: "EXPIRED_SELLING", severity: "CRITICAL",
        net_usd: 1_640_000, contract_id: "CT-77201", contract_type: "Agency agreement", contract_end_date: "2026-11-20", days_to_end: -16, auto_renew: false,
        detail: "Still invoicing 16 days after its only contract expired", watch_item_id: "wi-202", watch_status: "ESCALATED" }),
      item({ section: "CONTRACT", region: "APAC", golden_channel_id: "GCH-3008", channel_name: "Sakura Ortho Trading K.K.", flag: "EXPIRING", severity: "MEDIUM",
        net_usd: 1_870_000, contract_id: "CT-90455", contract_type: "Dealer agreement", contract_end_date: "2027-02-28", days_to_end: 84, auto_renew: true,
        detail: "Dealer agreement ends in 84 days (auto-renew)", watch_item_id: "wi-203", watch_status: "NEW" }),
    ],
    compliance: [
      item({ section: "COMPLIANCE", region: "EEMEA", golden_channel_id: "GCH-2011", channel_name: "Lumière Chirurgie SAS", flag: "MDM_BLOCK_NOT_IN_ERP", severity: "CRITICAL",
        net_usd: 2_150_000, case_count: 2, max_case_severity: "CRITICAL", case_types: ["Anti-bribery review", "Sanctions screening"], restricts_sales: true,
        source_systems: ["D365", "NETSUITE"], detail: "MDM block not propagated to NetSuite, which keeps invoicing", watch_item_id: "wi-301", watch_status: "NEW" }),
      item({ section: "COMPLIANCE", region: "Americas", golden_channel_id: "GCH-1022", channel_name: "Pioneer Surgical Supply Co.", flag: "OPEN_CASE", severity: "HIGH",
        net_usd: 2_480_000, case_count: 1, max_case_severity: "HIGH", case_types: ["Distributor due diligence"], restricts_sales: false,
        detail: "Open due-diligence case", watch_item_id: "wi-302", watch_status: "ACKNOWLEDGED" }),
      item({ section: "COMPLIANCE", region: "APAC", golden_channel_id: "GCH-3012", channel_name: "Straits MedTech Distributors Pte Ltd", flag: "LEGAL_REVIEW", severity: "HIGH",
        net_usd: 1_220_000, case_count: 1, max_case_severity: "HIGH", case_types: null, restricts_sales: null, redacted: true,
        detail: "Compliance details restricted to the Compliance function", watch_item_id: "wi-303", watch_status: "NEW" }),
    ],
  },
  wow: {
    prev_digest_id: "dg-2026-W48",
    prev_iso_week: "2026-W48",
    top_entered: [{ region: "Americas", golden_channel_id: "GCH-1031", channel_name: "Andes Medical Logistica Ltda", rank: 4, prev_rank: null, net_usd: 1_960_000, prev_net_usd: 1_510_000 }],
    top_exited: [{ region: "Americas", golden_channel_id: "GCH-1040", channel_name: "Great Plains Ortho Supply", rank: 12, prev_rank: 9, net_usd: 1_380_000, prev_net_usd: 1_520_000 }],
    rank_moves: [{ region: "APAC", golden_channel_id: "GCH-3012", channel_name: "Straits MedTech Distributors Pte Ltd", rank: 3, prev_rank: 6, net_usd: 1_220_000, prev_net_usd: 1_010_000 }],
    new_watch: [{ item_key: "ZERO_NEGATIVE:Americas:GCH-1095", section: "ZERO_NEGATIVE", region: "Americas", channel_name: "Bluebonnet Surgical Group", flag: "NEGATIVE" }],
    resolved_watch: [{ item_key: "CONTRACT:APAC:GCH-3021", section: "CONTRACT", region: "APAC", channel_name: "Harbour City Medical Ltd", flag: "EXPIRING" }],
    headline: [
      "Rolling 13-week net revenue $48.62M, +2.8% WoW",
      "APAC net revenue +8.1% WoW, led by Meridian Surgical Supply Pty Ltd",
      "Gulf Crescent Healthcare Trading LLC is still invoicing 16 days after its contract expired",
      "Lumière Chirurgie SAS: MDM block not propagated to NetSuite ($2.15M at risk)",
    ],
  },
  dq: {
    unmapped_usd: 84_300, unmapped_lines: 6, excluded_lines: 3,
    exceptions: [
      { reason: "UNMAPPED_CUSTOMER", source_system: "D365", source_doc: "CIV-004471", amount_usd: 52_100, detail: "CustAccount C-88412 has no MDM crosswalk entry" },
      { reason: "MISSING_FX_RATE", source_system: "NETSUITE", source_doc: "INV-2026-11873", amount_usd: null, detail: "No BRL rate for 2026-12-04; line excluded" },
    ],
    checks_passed: 21, checks_warn: 2, checks_failed: 0,
  },
  outbox_message_ids: ["ob-901", "ob-902"],
  view_note: null,
};

export const DIGEST_PREV: Digest = {
  ...DIGEST_CURRENT,
  digest_id: "dg-2026-W48",
  run_id: 918200001,
  iso_week: "2026-W48",
  week_label: "Week 48 · 23 – 29 Nov 2026",
  as_of_week_end: "2026-11-29",
  published_at: "2026-11-30T07:10:00Z",
  is_current: false,
  trigger: "APP_RUN_NOW",
  requested_by: "morgan.reyes@example.com",
  summary: { ...DIGEST_CURRENT.summary, total_net_usd: 47_300_000, wow_pct: -0.6,
    regions: DIGEST_CURRENT.summary.regions.map((r) => ({ ...r, net_usd: r.prev_net_usd ?? r.net_usd, wow_pct: 0.4 })) },
  wow: { ...DIGEST_CURRENT.wow, prev_digest_id: "dg-2026-W47", prev_iso_week: "2026-W47", headline: ["Rolling 13-week net revenue $47.30M, −0.6% WoW"] },
};

export const DIGEST_LIST: DigestListItem[] = [DIGEST_CURRENT, DIGEST_PREV].map((d, i) => ({
  digest_id: d.digest_id, run_id: d.run_id, iso_week: d.iso_week, week_label: d.week_label, as_of_week_end: d.as_of_week_end,
  trigger: d.trigger, requested_by: d.requested_by, published_at: d.published_at, is_current: d.is_current, summary: d.summary,
  wow_headline: d.wow.headline, top_entered: i === 0 ? 1 : 2, top_exited: i === 0 ? 1 : 2, new_watch: i === 0 ? 1 : 3, resolved_watch: i === 0 ? 1 : 0,
}));

// ───────────────────────────── watch items + channel drill-down ─────────────────────────────
export const WATCH_101: WatchItem = {
  item_id: "wi-101", item_key: "ZERO_NEGATIVE:Americas:GCH-1095", section: "ZERO_NEGATIVE", rule_id: "R-ZERO-NEG",
  golden_channel_id: "GCH-1095", channel_name: "Bluebonnet Surgical Group", region: "Americas", severity: "HIGH",
  title: "Negative net revenue over 13 weeks", detail: "Credit memos exceed invoices over 13 weeks (returns of recalled instrument trays)",
  status: "NEW", owner: null, escalation_level: 0, escalation_target: null,
  first_seen_digest: "dg-2026-W49", last_seen_digest: "dg-2026-W49", first_seen_at: "2026-12-07T07:12:00Z", last_seen_at: "2026-12-07T07:12:00Z",
  ack_due_at: "2026-12-09T07:12:00Z", sla_breached: false, acknowledged_by: null, acknowledged_at: null, resolved_at: null, note: null, can_act: true,
};

export const WATCH_EVENTS: WatchItemEvent[] = [
  { event_id: "ev-1", item_id: "wi-101", at: "2026-12-07T07:12:00Z", actor: "weekly-job", event_type: "CREATED", from_status: null, to_status: "NEW", reason: "Net −$42.8k over 13 weeks", source: "job" },
];

export const CHANNEL_1095: ChannelDetail = {
  channel: {
    golden_channel_id: "GCH-1095", channel_name: "Bluebonnet Surgical Group", channel_type: "Distributor", region: "Americas", sub_region: "North America",
    country: "US", country_name: "United States", lifecycle_status: "ACTIVE", legal_status: "CLEAR", compliance_tier: "Standard",
    survivorship_source: "NETSUITE", survivorship_rule: "Most recent verified legal name", data_steward: "mdm.stewards@example.com", record_version: 7,
  },
  weekly: [
    { week_start: "2026-11-16", iso_week: "2026-W47", net_usd: 12_400, invoice_usd: 14_000, credit_usd: 1_600 },
    { week_start: "2026-11-23", iso_week: "2026-W48", net_usd: -38_200, invoice_usd: 9_800, credit_usd: 48_000 },
    { week_start: "2026-11-30", iso_week: "2026-W49", net_usd: -17_000, invoice_usd: 37_400, credit_usd: 54_400 },
  ],
  lines: [
    { line_id: "NS-INV-2026-11802-1", source_system: "NETSUITE", source_doc: "INV-2026-11802", doc_type: "INVOICE", doc_date: "2026-12-02", iso_week: "2026-W49",
      item_code: "TRAY-4410", item_description: "Instrument tray, hip system", franchise: "Orthopaedics", quantity: 4, currency: "USD", amount_local: 37_400, fx_rate_to_usd: 1, amount_usd: 37_400, source_customer_key: "NS-CUST-55102" },
    { line_id: "NS-CM-2026-00431-1", source_system: "NETSUITE", source_doc: "CM-2026-00431", doc_type: "CREDIT_MEMO", doc_date: "2026-12-03", iso_week: "2026-W49",
      item_code: "TRAY-4410", item_description: "Instrument tray, hip system (recall return)", franchise: "Orthopaedics", quantity: -6, currency: "USD", amount_local: -54_400, fx_rate_to_usd: 1, amount_usd: -54_400, source_customer_key: "NS-CUST-55102" },
  ],
  xref: [
    { source_system: "NETSUITE", source_key: "NS-CUST-55102", source_name: "Bluebonnet Surgical Group, Inc.", source_legal_entity: "US01", match_method: "EXACT_TAX_ID", match_score: 1, is_survivor: true, xref_status: "ACTIVE" },
  ],
  contracts: [
    { contract_id: "CT-81002", contract_type: "Distribution agreement", franchise_scope: "Orthopaedics", start_date: "2024-07-01", end_date: "2027-06-30", auto_renew: true, contract_status: "ACTIVE", notice_period_days: 90, days_to_end: 206 },
  ],
  compliance: [],
  watch_items: [WATCH_101],
};

export const CHANNEL_3012_REDACTED: ChannelDetail = {
  ...CHANNEL_1095,
  channel: { ...CHANNEL_1095.channel, golden_channel_id: "GCH-3012", channel_name: "Straits MedTech Distributors Pte Ltd", region: "APAC", sub_region: "Southeast Asia", country: "SG", country_name: "Singapore", legal_status: "UNDER_REVIEW" },
  compliance: [
    { case_id: "CC-5521", case_type: null, severity: "HIGH", case_status: "OPEN", opened_date: "2026-10-12", target_close_date: "2027-01-15", owner_function: "Compliance", restricts_sales: false, summary: null, redacted: true },
  ],
  watch_items: [],
};

// ───────────────────────────── agent ─────────────────────────────
export const AGENT_RUNNING: AgentRun = {
  run_id: "ar-77", item_key: "ZERO_NEGATIVE:Americas:GCH-1095", digest_id: "dg-2026-W49", status: "RUNNING",
  steps: [{ at: "2026-12-07T08:00:00Z", kind: "stage", label: "Checking governed revenue lines", ok: true }],
  result: null, error: null, model: "databricks-claude-sonnet-5", created_at: "2026-12-07T08:00:00Z", finished_at: null,
};

export function agentCompleted(expiresAt: string): AgentRun {
  return {
    ...AGENT_RUNNING,
    status: "COMPLETED",
    steps: [
      ...AGENT_RUNNING.steps,
      { at: "2026-12-07T08:00:01Z", kind: "tool", label: "get_channel_lines(GCH-1095)", ok: true },
      { at: "2026-12-07T08:00:03Z", kind: "validation", label: "Grounding check: 2 evidence ids", ok: true },
    ],
    result: {
      summary: "Bluebonnet's net turned negative because a recall return credit memo ($54.4k) exceeded the week's invoices.",
      drivers: [{ text: "Recall return of hip instrument trays credited on 3 Dec", evidence_ids: ["NS-CM-2026-00431-1"] }],
      follow_ups: ["Which other channels received credit memos for TRAY-4410 this quarter?"],
      proposal: { action: "ESCALATE", item_id: "wi-101", reason: "Negative net driven by recall returns; Division Head should review the credit policy", owner: null, confirmation_token: "tok-abc", expires_at: expiresAt },
      grounded_ids: ["NS-CM-2026-00431-1", "NS-INV-2026-11802-1"],
    },
    finished_at: "2026-12-07T08:00:04Z",
  };
}

// ───────────────────────────── chat ─────────────────────────────
export const CHAT_RUNNING: ChatMessage = {
  message_id: "cm-1", thread_id: "th-1", at: "2026-12-07T09:00:00Z", actor: "dana.whitfield@example.com",
  question: "Top 5 APAC channels by net revenue this quarter", status: "RUNNING", answer_text: null, sql: null, columns: [], rows: [], row_count: 0,
  source: null, genie_conversation_id: null, error: null, view_note: null,
};
export const CHAT_DONE: ChatMessage = {
  ...CHAT_RUNNING, status: "COMPLETED",
  answer_text: "Meridian Surgical Supply Pty Ltd leads APAC with $2.33M over the rolling 13 weeks.",
  sql: "SELECT channel_name, SUM(net_usd) AS net_usd\nFROM gold_weekly_channel_revenue\nWHERE region = 'APAC'\nGROUP BY channel_name\nORDER BY net_usd DESC\nLIMIT 5",
  columns: ["channel_name", "net_usd"],
  rows: [["Meridian Surgical Supply Pty Ltd", 2330000], ["Sakura Ortho Trading K.K.", 1870000], ["Straits MedTech Distributors Pte Ltd", 1220000]],
  row_count: 3, source: "warehouse_rerun", genie_conversation_id: "gc-1",
};

// ───────────────────────────── mapping ─────────────────────────────
export const MAPPING: MappingDoc = {
  systems: [
    { name: "Oracle NetSuite", role: "ERP for Americas and APAC subsidiaries", extraction: "SuiteQL saved search export", objects: ["subsidiary", "customer", "transaction", "transactionLine"], cadence: "Weekly, Monday 06:00 UTC" },
    { name: "Microsoft Dynamics 365 F&O", role: "ERP for EEMEA legal entities", extraction: "Data entities via OData", objects: ["CustTable", "CustInvoiceJour", "CustInvoiceTrans"], cadence: "Weekly, Monday 06:00 UTC" },
    { name: "Global MDM", role: "Golden channel, crosswalk, hierarchy, contracts, compliance, FX", extraction: "MDM publication tables", objects: ["channel_golden", "channel_xref", "contract", "compliance_case", "fx_rate"], cadence: "Daily" },
  ],
  rows: [
    { mapping_id: "M-NS-001", source_system: "Oracle NetSuite", source_table: "transactionLine", source_field: "netamount", source_type: "CURRENCY", bronze_table: "bronze_ns_transaction_line", bronze_column: "netamount", target_layer: "silver", target_table: "silver_revenue_line", target_column: "amount_local", target_type: "DECIMAL(18,2)", transformation: "Sign flipped: NetSuite stores revenue lines as negative amounts", dq_check: "not null" },
    { mapping_id: "M-D365-004", source_system: "Microsoft Dynamics 365 F&O", source_table: "CustInvoiceTrans", source_field: "LineAmount", source_type: "REAL", bronze_table: "bronze_d365_custinvoicetrans", bronze_column: "LineAmount", target_layer: "silver", target_table: "silver_revenue_line", target_column: "amount_local", target_type: "DECIMAL(18,2)", transformation: "As-is; credit notes carry negative LineAmount", dq_check: "not null" },
    { mapping_id: "M-MDM-002", source_system: "Global MDM", source_table: "channel_xref", source_field: "golden_channel_id", source_type: "STRING", bronze_table: "bronze_mdm_channel_xref", bronze_column: "golden_channel_id", target_layer: "gold", target_table: "gold_weekly_channel_revenue", target_column: "golden_channel_id", target_type: "STRING", transformation: "Crosswalk resolves NetSuite + D365 customer keys to one golden channel", dq_check: "every revenue line maps to a golden id" },
  ],
  validated: { checked: 3, missing: [] },
};

// ───────────────────────────── pipelines ─────────────────────────────
export const JOB_RUN_RUNNING: JobRun = {
  run_id: 918273700, state: "RUNNING", result_state: null, trigger: "ONE_TIME", as_of_week: "auto", requested_by: "dana.whitfield@example.com",
  start_time: "2026-12-09T10:00:00Z", end_time: null, duration_s: null, url: "https://example.cloud.databricks.com/jobs/4411/runs/918273700", digest_id: null,
  tasks: [
    { task_key: "validate_sources", state: "TERMINATED", result_state: "SUCCESS", start_time: "2026-12-09T10:00:05Z", duration_s: 41 },
    { task_key: "build_silver", state: "RUNNING", result_state: null, start_time: "2026-12-09T10:00:50Z", duration_s: null },
    { task_key: "build_gold", state: "PENDING", result_state: null, start_time: null, duration_s: null },
    { task_key: "publish_digest", state: "PENDING", result_state: null, start_time: null, duration_s: null },
  ],
};

export const PIPELINES: PipelinesInfo = {
  job: {
    job_id: 4411, name: "stryker-uc12-revenue-updates-weekly", url: "https://example.cloud.databricks.com/jobs/4411",
    schedule: { cron: "0 0 7 ? * MON", timezone: "UTC", pause_status: "PAUSED", description: "Mondays 07:00 UTC" },
    tasks: [
      { task_key: "validate_sources", depends_on: [], description: "Row counts and schema checks on the bronze extracts", kind: "python" },
      { task_key: "build_silver", depends_on: ["validate_sources"], description: "MDM crosswalk, FX → USD, NetSuite sign convention", kind: "sql" },
      { task_key: "build_gold", depends_on: ["build_silver"], description: "Weekly channel revenue, scorecard, update facts, DQ", kind: "sql" },
      { task_key: "publish_digest", depends_on: ["build_gold"], description: "Digest + watch items + Teams outbox in Lakebase", kind: "python" },
    ],
    compute: "Serverless jobs compute",
  },
  runs: [
    { ...JOB_RUN_RUNNING, run_id: 918273645, state: "TERMINATED", result_state: "SUCCESS", trigger: "PERIODIC", requested_by: null, as_of_week: "2026-12-06",
      start_time: "2026-12-07T07:00:00Z", end_time: "2026-12-07T07:12:00Z", duration_s: 720, digest_id: "dg-2026-W49",
      url: "https://example.cloud.databricks.com/jobs/4411/runs/918273645", tasks: [] },
  ],
  dq_checks: [
    { check_id: "DQ-S-01", layer: "silver", table_name: "silver_revenue_line", rule: "every line maps to a golden channel", status: "WARN", failed_rows: 6, detail: "6 lines from unmapped D365 customers" },
    { check_id: "DQ-G-02", layer: "gold", table_name: "gold_weekly_channel_revenue", rule: "net = invoices − credit memos", status: "PASS", failed_rows: 0, detail: "" },
  ],
  tables: [
    { name: "bronze_ns_transaction_line", layer: "bronze", rows: 96, comment: "NetSuite transaction lines (native fields)" },
    { name: "gold_weekly_channel_revenue", layer: "gold", rows: 1248, comment: "Net revenue per golden channel and ISO week" },
  ],
};

// ───────────────────────────── alerting + outbox ─────────────────────────────
export const ALERTING: AlertingInfo = {
  rules: [
    { rule_id: "R-ZERO-NEG", name: "Zero or negative sales", description: "Active channels with net ≤ threshold over the rolling window", section: "ZERO_NEGATIVE",
      enabled: true, severity: "HIGH", threshold_value: 0, threshold_unit: "USD", channels: ["teams:division-head"], ack_sla_hours: 48,
      escalation_path: ["Regional Lead", "Division Head"], version: 3, updated_by: "dana.whitfield@example.com", updated_at: "2026-12-01T10:00:00Z" },
    { rule_id: "R-CONTRACT", name: "Expiring contracts", description: "Contracts ending within the horizon", section: "CONTRACT",
      enabled: true, severity: "MEDIUM", threshold_value: 90, threshold_unit: "days", channels: ["teams:division-head", "email:division-head"], ack_sla_hours: 72,
      escalation_path: ["Regional Lead", "Division Head"], version: 1, updated_by: null, updated_at: null },
  ],
  settings: [
    { key: "top_n", value: 10, unit: "channels", description: "Channels in each region's top list", min_value: 3, max_value: 25, version: 1, updated_by: null, updated_at: null },
    { key: "contract_horizon_days", value: 90, unit: "days", description: "Contracts ending within this many days are flagged", min_value: 30, max_value: 180, version: 2, updated_by: "dana.whitfield@example.com", updated_at: "2026-11-20T09:00:00Z" },
  ],
  adapters: {
    teams: { configured: false, mode: "SIMULATED", target: "Division Head · Weekly revenue" },
    email: { configured: false, mode: "SIMULATED", target: "division-head@example.com" },
  },
  card_schema: { version: "1.5", elements: [{ type: "TextBlock", purpose: "Week label and headline" }, { type: "FactSet", purpose: "KPIs" }], sample: null },
  escalation_matrix: [
    { level: 1, target: "Regional Lead", when: "Not acknowledged within the rule SLA" },
    { level: 2, target: "Division Head", when: "Still open 24 h after level 1" },
    { level: 3, target: "Chief Compliance Officer", when: "Compliance items still open 48 h after level 2" },
  ],
};

export const RULE_HISTORY: RuleChange[] = [
  { change_id: "rc-1", at: "2026-12-01T10:00:00Z", actor: "dana.whitfield@example.com", target: "rule", key: "R-ZERO-NEG", old_value: { ack_sla_hours: 72 }, new_value: { ack_sla_hours: 48 }, reason: "Faster follow-up on returns" },
];

export const SAMPLE_CARD: AdaptiveCard = {
  type: "AdaptiveCard", version: "1.5",
  body: [
    { type: "TextBlock", text: "Weekly revenue update · Week 49", size: "Large", weight: "Bolder" },
    { type: "TextBlock", text: "Rolling 13-week net **$48.62M**, +2.8% WoW", isSubtle: true, wrap: true },
    { type: "FactSet", facts: [{ title: "Selling channels", value: "88 of 96" }, { title: "Revenue at risk", value: "$1.87M" }] },
    { type: "ColumnSet", columns: [
      { type: "Column", width: "auto", items: [{ type: "TextBlock", text: "APAC", weight: "Bolder" }] },
      { type: "Column", width: "stretch", items: [{ type: "TextBlock", text: "+8.1% WoW", color: "Good" }] },
      { type: "Column", width: "80px", items: [{ type: "TextBlock", text: "$9.62M" }] },
    ] },
    { type: "Container", style: "attention", items: [{ type: "TextBlock", text: "Gulf Crescent still invoicing after contract expiry", color: "Attention", wrap: true }] },
    { type: "ActionSet", actions: [{ type: "Action.OpenUrl", title: "Open the weekly update", url: "https://example.databricksapps.com/weekly" }] },
  ],
  actions: [{ type: "Action.OpenUrl", title: "Ask a follow-up", url: "https://example.databricksapps.com/chat" }],
};

export const OUTBOX: OutboxMessage[] = [
  { message_id: "ob-901", created_at: "2026-12-07T07:12:30Z", digest_id: "dg-2026-W49", item_id: null, kind: "WEEKLY_DIGEST", channel: "teams",
    target: "Division Head · Weekly revenue", subject: "Weekly revenue update · Week 49", status: "SIMULATED", attempts: 1, last_error: null, sent_at: null },
  { message_id: "ob-902", created_at: "2026-12-07T07:12:31Z", digest_id: "dg-2026-W49", item_id: null, kind: "WEEKLY_DIGEST", channel: "email",
    target: "division-head@example.com", subject: "Weekly revenue update · Week 49", status: "SIMULATED", attempts: 1, last_error: null, sent_at: null },
  { message_id: "ob-903", created_at: "2026-12-07T07:12:32Z", digest_id: "dg-2026-W49", item_id: "wi-202", kind: "ALERT", channel: "teams",
    target: "Compliance · Alerts", subject: "Expired contract still invoicing: Gulf Crescent", status: "FAILED", attempts: 3, last_error: "Webhook returned 400", sent_at: null },
];

export const OUTBOX_901: OutboxMessage = {
  ...OUTBOX[0],
  payload: { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: SAMPLE_CARD }] },
};
export const OUTBOX_902: OutboxMessage = {
  ...OUTBOX[1],
  payload: { to: ["division-head@example.com"], subject: "Weekly revenue update · Week 49", text: "Rolling 13-week net revenue $48.62M (+2.8% WoW).", html: "<p>Rolling 13-week net revenue</p>" },
};

// ───────────────────────────── admin / platform ─────────────────────────────
export const GRANTS: RoleGrant[] = [
  { email: "dana.whitfield@example.com", role: "ADMIN", region: null, granted_by: "deploy", granted_at: "2026-12-01T00:00:00Z", bootstrap: true },
  { email: "morgan.reyes@example.com", role: "DIVISION_HEAD", region: null, granted_by: "dana.whitfield@example.com", granted_at: "2026-12-02T09:00:00Z" },
  { email: "kenji.ito@example.com", role: "REGIONAL_LEAD", region: "APAC", granted_by: "dana.whitfield@example.com", granted_at: "2026-12-02T09:05:00Z" },
];
export const AUDIT: AccessAudit[] = [
  { audit_id: "aa-1", at: "2026-12-02T09:05:00Z", actor: "dana.whitfield@example.com", action: "GRANT", target_email: "kenji.ito@example.com", role: "REGIONAL_LEAD", region: "APAC", reason: "APAC lead onboarding" },
];
export const HEALTH: Health = {
  status: "ok", version: "1.0.0", app_name: "stryker-uc12-revenue-updates",
  lakebase: { ok: true, latency_ms: 4.2, error: null, schema: "stryker_uc12_revenue_updates", migrations: "7/7" },
  warehouse: { ok: true, latency_ms: 310, error: null },
  genie: { configured: true, space_id: "01f1aa00" },
  llm: { endpoint: "databricks-claude-sonnet-5" },
  job: { configured: true, job_id: 4411 },
};
export const RESOURCES: { groups: ResourceGroup[] } = {
  groups: [
    { title: "Lakebase", items: [
      { label: "Project", value: "stryker-demo", url: "https://example.cloud.databricks.com/lakebase/projects/stryker-demo" },
      { label: "Schema", value: "stryker_uc12_revenue_updates", url: null },
    ] },
    { title: "Jobs", items: [{ label: "Weekly job", value: "stryker-uc12-revenue-updates-weekly", url: "https://example.cloud.databricks.com/jobs/4411" }] },
  ],
};
