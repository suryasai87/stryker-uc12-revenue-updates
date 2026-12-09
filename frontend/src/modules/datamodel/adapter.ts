// Revenue Updates adapter: GET /api/data-model (frontend/src/lib/types.ts DataModelPayload) → ErModel.
//
//   {catalog, schemas:[{name, comment, full_name, layer?}],
//    tables:[{name, schema, layer, comment, row_count, primary_key, domain, full_name, columns:[{name, type, comment, nullable}]}],
//    domains:[{name, description, tables}], relationships:[{from:"schema.table.col", to:"schema.table.col", label}],
//    primary_keys:{table:[cols]}, architecture:{title, boundary, nodes:[{id, label, kind, lane?, sublabel?, col?, row?,
//    targets?, summary?, facts?}], edges:[{from, to, label}]}}
//
// Layers: bronze · silver · gold (one Unity Catalog schema) · lakebase_app (the app's Lakebase schema). Both stores use
// the schema name stryker_uc12_revenue_updates, so the lane comes from the explicit `layer`, and a table id is
// "<schema>.<table>"; only if a Unity Catalog and a Lakebase table ever share schema.table does the Lakebase one get
// the id "lakebase:<schema>.<table>". A composite end is written "schema.table.(a, b)".
// Tolerant by design: an older or partial payload still produces a model, with the missing parts derived
// client-side and flagged in `derived` so the UI can say so. Never throws.
import { LANE_ORDER, MEDALLION_LANES, fallbackLane } from "./config";
import type {
  ErArchEdge, ErArchNode, ErColumn, ErDomain, ErEnd, ErFact, ErLane, ErModel, ErRelationship, ErTable,
} from "./types";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : d);
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
};

const NETSUITE_LABELS = {
  subsidiary: "NetSuite subsidiaries", customer: "NetSuite customers (channels)", transaction: "NetSuite invoices & credit memos",
  line: "NetSuite document lines",
};

/** Plain-language names for the entity view (everything else is humanized). */
export const TABLE_LABELS: Record<string, string> = {
  bronze_netsuite_subsidiary: NETSUITE_LABELS.subsidiary,
  bronze_netsuite_customer: NETSUITE_LABELS.customer,
  bronze_netsuite_transaction: NETSUITE_LABELS.transaction,
  bronze_netsuite_transactionline: NETSUITE_LABELS.line,
  bronze_ns_subsidiary: NETSUITE_LABELS.subsidiary,
  bronze_ns_customer: NETSUITE_LABELS.customer,
  bronze_ns_transaction: NETSUITE_LABELS.transaction,
  bronze_ns_transaction_line: NETSUITE_LABELS.line,
  bronze_d365_custtable: "D365 customer accounts",
  bronze_d365_custinvoicejour: "D365 invoice journal",
  bronze_d365_custinvoicetrans: "D365 invoice lines",
  bronze_mdm_channel_golden: "MDM golden channels",
  bronze_mdm_xref: "MDM crosswalk",
  bronze_mdm_channel_xref: "MDM crosswalk",
  bronze_mdm_region_hierarchy: "Region hierarchy",
  bronze_mdm_contract: "MDM contracts",
  bronze_mdm_compliance_case: "MDM compliance cases",
  bronze_mdm_fx_rate: "Treasury FX rates",
  silver_channel: "Golden channels (conformed)",
  silver_channel_xref: "Crosswalk (conformed)",
  silver_revenue_line: "Revenue lines (USD)",
  silver_contract: "Contracts (conformed)",
  silver_compliance_case: "Compliance cases (conformed)",
  silver_dq_exception: "DQ exceptions",
  gold_weekly_channel_revenue: "Weekly channel revenue",
  gold_channel_scorecard: "Channel scorecard",
  gold_weekly_update_facts: "Weekly update facts",
  gold_dq_results: "DQ check results",
  digest: "Published digests",
  digest_item: "Digest items",
  watch_item: "Watch items",
  watch_item_event: "Triage events (append-only)",
  outbox_message: "Teams / email outbox",
  alert_rule: "Alert rules",
  digest_setting: "Digest settings",
  rule_change: "Rule & setting changes",
  chat_message: "Chat messages (Genie)",
  agent_run: "Agent runs",
  role_grant: "Role grants",
  access_audit: "Access audit",
};

/** The app's own Lakebase tables (used only when a payload omits the layer). */
const LAKEBASE_TABLES = new Set(["digest", "digest_item", "watch_item", "watch_item_event", "outbox_message", "alert_rule",
  "digest_setting", "rule_change", "chat_message", "agent_run", "role_grant", "access_audit"]);

export function humanize(name: string): string {
  const s = name.replace(/^(bronze|silver|gold)_/, "").replace(/_/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : name;
}

/**
 * Lane of a table from its layer, else hints in the layer / schema, else its name. The Unity Catalog and Lakebase
 * schemas share one name here, so a schema alone never decides the lane.
 */
export function laneOf(layer: string, schema = "", name = ""): string {
  const l = layer.toLowerCase().replace(/[\s-]+/g, "_");
  if (LANE_ORDER.includes(l)) return l;
  const hint = `${l} ${schema.toLowerCase()}`;
  if (/lakebase|postgres|app_schema/.test(hint)) return "lakebase_app";
  for (const id of ["bronze", "silver", "gold"]) if (hint.includes(id) || name.startsWith(`${id}_`)) return id;
  if (!l && LAKEBASE_TABLES.has(name)) return "lakebase_app";
  return l || "other";
}

const isLakebase = (lane: string) => lane.startsWith("lakebase");

const firstSentence = (s: string) => {
  const m = /^(.+?[.;])(\s|$)/.exec(s.trim());
  return (m ? m[1] : s).trim();
};

const slug = (s: string) => s.toLowerCase().replace(/&/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** `*_id` leading column → key (the same rule as the backend's PK inference). */
export function inferPrimaryKey(columns: { name: string }[]): string[] {
  const c = columns[0]?.name ?? "";
  return /^[a-z0-9_]*_id$/.test(c) ? [c] : [];
}

/** "schema.table.col" | "schema.table.(a,b)" | "table.col" → end (table resolved against the known ids). */
export function parseEnd(s: string, known?: Set<string>): ErEnd {
  const raw = String(s ?? "").trim();
  let table: string;
  let columns: string[];
  const m = /^(.+)\.\(([^)]*)\)$/.exec(raw);
  if (m) {
    table = m[1];
    columns = m[2].split(",").map((c) => c.trim()).filter(Boolean);
  } else {
    const i = raw.lastIndexOf(".");
    table = i > 0 ? raw.slice(0, i) : raw;
    columns = i > 0 ? [raw.slice(i + 1)] : [];
  }
  if (known && !known.has(table)) {
    const hit = [...known].filter((k) => k.endsWith(`.${table}`));
    if (hit.length === 1) table = hit[0];
  }
  return { table, columns };
}

// ── tables ──────────────────────────────────────────────────────────────────────────────────────────────────
interface RawTable { o: Obj; schema: string; layer: string }
interface SchemaInfo { comment: string; full: string }
type Store = ErTable["store"];

const APP_SCHEMA = "stryker_uc12_revenue_updates";
const DEFAULT_SCHEMA: Record<string, string> = {
  bronze: APP_SCHEMA, silver: APP_SCHEMA, gold: APP_SCHEMA, lakebase_app: APP_SCHEMA,
};

/** Schemas are keyed by store and name: the Unity Catalog and the Lakebase schema may carry the same name. */
const schemaKey = (store: Store, name: string) => `${store}|${name}`;

function collectTables(p: Obj): { raw: RawTable[]; schemas: Map<string, SchemaInfo> } {
  const raw: RawTable[] = [];
  const schemas = new Map<string, SchemaInfo>();
  const s = p.schemas;
  const storeOf = (o: Obj): Store => (str(o.store) === "lakebase" || isLakebase(laneOf(str(o.layer))) ? "lakebase" : "uc");
  if (Array.isArray(s)) {
    for (const x of s) {
      const so = obj(x);
      const name = typeof x === "string" ? x : str(so.name) || str(so.schema);
      if (!name) continue;
      const key = schemaKey(storeOf(so), name);
      if (!schemas.has(key)) schemas.set(key, { comment: str(so.comment), full: str(so.full_name) });
      for (const t of arr(so.tables)) raw.push({ o: obj(t), schema: name, layer: str(obj(t).layer) || str(so.layer) });
    }
  } else if (s && typeof s === "object") {
    for (const [k, v] of Object.entries(s as Obj)) {
      schemas.set(schemaKey(storeOf(obj(v)), k), { comment: typeof v === "string" ? v : str(obj(v).comment), full: str(obj(v).full_name) });
    }
  }
  const flat: [string | undefined, unknown][] = Array.isArray(p.tables) ? p.tables.map((t) => [undefined, t]) : Object.entries(obj(p.tables));
  for (const [key, t] of flat) {
    const o = obj(t);
    const ref = str(o.name) || str(o.table) || key || "";
    const parts = ref.split(".");
    const schema = str(o.schema) || (parts.length > 1 ? parts[parts.length - 2] : "");
    raw.push({ o: { ...o, name: parts[parts.length - 1] }, schema, layer: str(o.layer) });
  }
  const lb = obj(p.lakebase);
  for (const t of arr(lb.tables)) raw.push({ o: obj(t), schema: str(lb.schema), layer: str(obj(t).layer) || "lakebase_app" });
  return { raw, schemas };
}

function toTable(r: RawTable, pkMap: Obj, derivedPk: { v: boolean }): ErTable | null {
  const o = r.o;
  let name = str(o.name) || str(o.table);
  if (name.includes(".")) name = name.split(".").pop()!;
  if (!name) return null;
  const lane = laneOf(r.layer, r.schema, name);
  const schema = r.schema || DEFAULT_SCHEMA[lane] || lane;
  const id = `${schema}.${name}`;
  const fullName = str(o.full_name) || id;
  const columns: ErColumn[] = arr(o.columns).map((c) => {
    const co = obj(c);
    return { name: str(co.name) || str(co.column), type: str(co.type) || str(co.data_type) || "?", comment: str(co.comment),
      pk: co.pk === true || co.primary_key === true, nullable: typeof co.nullable === "boolean" ? co.nullable : null };
  }).filter((c) => c.name);
  const has = (c: string) => columns.some((x) => x.name === c);
  const declared = [arr(o.primary_key), arr(pkMap[fullName]), arr(pkMap[id]), arr(pkMap[name])]
    .map((a) => a.map(String).filter(has)).find((a) => a.length) ?? [];
  let pk = declared;
  let pkSource: ErTable["pkSource"] = null;
  if (pk.length) pkSource = o.primary_key_source === "inferred" ? "inferred" : "declared";
  else if (columns.some((c) => c.pk)) { pk = columns.filter((c) => c.pk).map((c) => c.name); pkSource = "api"; }
  else { pk = inferPrimaryKey(columns); pkSource = pk.length ? "derived" : null; if (pk.length) derivedPk.v = true; }
  for (const c of columns) c.pk = pk.includes(c.name);
  return {
    id, name, label: TABLE_LABELS[name] ?? humanize(name), schema, fullName,
    lane, domain: str(o.domain), store: isLakebase(lane) ? "lakebase" : "uc", comment: str(o.comment),
    rowCount: num(o.row_count) ?? num(o.rows), primaryKey: pk, pkSource, producer: str(o.producer) || null, columns,
  };
}

/** Drop exact duplicates; when one schema.table lives in both stores, the Lakebase copy becomes "lakebase:<id>". */
function uniqueIds(list: ErTable[]): ErTable[] {
  const seen = new Set<string>();
  const out: ErTable[] = [];
  for (const t of list) {
    const k = `${t.store}|${t.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  const stores = new Map<string, Set<Store>>();
  for (const t of out) stores.set(t.id, (stores.get(t.id) ?? new Set<Store>()).add(t.store));
  for (const t of out) if (t.store === "lakebase" && stores.get(t.id)!.size > 1) t.id = `lakebase:${t.id}`;
  return out;
}

/** "table", "schema.table", "catalog.schema.table" or "lakebase:schema.table" → every table it may name. */
function makeResolver(tables: ErTable[]) {
  const byId = new Map(tables.map((t) => [t.id, t]));
  const byFull = new Map(tables.map((t) => [t.fullName, t]));
  const byName = new Map<string, ErTable[]>();
  for (const t of tables) byName.set(t.name, [...(byName.get(t.name) ?? []), t]);
  return (ref: string): ErTable[] => {
    const r = ref.trim();
    const parts = r.split(".").filter(Boolean);
    // a physical name (catalog.schema.table / database.schema.table) is unambiguous
    if (parts.length >= 3 && byFull.has(r)) return [byFull.get(r)!];
    for (let i = 0; i < parts.length - 1; i++) {
      const hit = byId.get(parts.slice(i).join("."));
      if (hit) {
        const twin = byId.get(`lakebase:${hit.id}`);
        return twin ? [hit, twin] : [hit];
      }
    }
    return parts.length ? byName.get(parts[parts.length - 1]) ?? [] : [];
  };
}

/** Split "x.y.col" / "x.y.(a,b)" into the table reference and its columns (no resolution). */
function splitEnd(s: string): { ref: string; columns: string[] } {
  const e = parseEnd(s);
  return { ref: e.table, columns: e.columns };
}

/** Pick the pair of candidate tables for a relationship: same store first, then the Unity Catalog tables. */
function pickPair(fc: ErTable[], tc: ErTable[]): [ErTable, ErTable] | null {
  let best: [ErTable, ErTable] | null = null;
  let score = Infinity;
  for (const a of fc) for (const b of tc) {
    const s = (a.store === b.store ? 0 : 2) + (a.store === "uc" ? 0 : 1) + (b.store === "uc" ? 0 : 1);
    if (s < score) { score = s; best = [a, b]; }
  }
  return best;
}

// ── architecture ────────────────────────────────────────────────────────────────────────────────────────────
interface SystemDefaults { match: RegExp; landing: RegExp; summary: string; facts: ErFact[] }
/** What each system of record outside the boundary feeds: summary, read/write facts and its bronze landing tables. */
const SYSTEMS: SystemDefaults[] = [
  { match: /netsuite/i, landing: /^bronze_(netsuite|ns)_/,
    summary: "ERP of record for the Americas and APAC subsidiaries (plus US export sales to the Middle East): customers and invoice / credit-memo revenue",
    facts: [{ label: "App reads", value: "Subsidiaries, customers (channels / partners), invoice and credit-memo headers and lines (synthetic SuiteQL extracts)" },
      { label: "App writes", value: "Nothing" }, { label: "Write-back", value: "No" }] },
  { match: /dynamics|d365/i, landing: /^bronze_d365_/,
    summary: "ERP of record for the EEMEA legal entities and two acquired business units: customer accounts and invoice journals",
    facts: [{ label: "App reads", value: "CustTable accounts, CustInvoiceJour headers and CustInvoiceTrans lines (synthetic Synapse Link export)" },
      { label: "App writes", value: "Nothing" }, { label: "Write-back", value: "No" }] },
  { match: /mdm|master data/i, landing: /^bronze_mdm_/,
    summary: "Global master data: one golden record per selling channel, the cross-ERP crosswalk, region hierarchy, contracts, compliance cases and Treasury FX rates",
    facts: [{ label: "App reads", value: "Golden channels, source crosswalk, region hierarchy, contracts, compliance cases and FX rates" },
      { label: "App writes", value: "Nothing: an MDM block missing in an ERP is flagged, never pushed back" }, { label: "Write-back", value: "No" }] },
];
const DEFAULT_SYSTEMS = [
  { id: "netsuite", label: "Oracle NetSuite", sub: "subsidiaries · customers/partners · invoices & credit memos" },
  { id: "d365", label: "Microsoft Dynamics 365 F&O", sub: "CustTable · CustInvoiceJour/Trans" },
  { id: "mdm", label: "Global MDM", sub: "golden channels · crosswalk · region hierarchy · contracts · compliance · FX" },
];

/** Bronze landing tables of a system of record (Unity Catalog only). */
const landingOf = (sys: SystemDefaults, tables: ErTable[]) => tables.filter((t) => t.store === "uc" && sys.landing.test(t.name)).map((t) => t.id);

const KIND_MAP: Record<string, ErArchNode["kind"]> = {
  external: "external", uc: "layer", layer: "layer", ml: "layer", lakebase: "store", store: "store",
  app: "service", service: "service", genie: "service", consumer: "consumer",
};
const KIND_PRODUCTS: Record<string, string[]> = {
  uc: ["unity-catalog", "delta-lake"], layer: ["unity-catalog", "delta-lake"], ml: ["unity-catalog", "mlflow"], lakebase: ["lakebase"],
  store: ["lakebase"], app: ["databricks-apps"], service: ["databricks-apps"], genie: ["genie"],
};

const monoOf = (label: string) => label.replace(/[^A-Za-z ]/g, " ").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const edgeKind = (label: string, kind: string) => kind || (/write/i.test(label) ? "write" : /sync|publish/i.test(label) ? "publish" : "flow");
const isGenie = (n: ErArchNode) => n.products.includes("genie");

/**
 * Grid positions for nodes the payload did not place: the UC lanes on row 0, then the app and its consumers; the
 * Lakebase app schema under the app and Genie under the last UC lane.
 */
function place(nodes: ErArchNode[], explicit: Set<string>) {
  const taken = new Set(nodes.filter((n) => explicit.has(n.id)).map((n) => `${n.col},${n.row}`));
  const free = (row: number, from = 1) => { let c = from; while (taken.has(`${c},${row}`)) c += 1; return c; };
  const put = (n: ErArchNode, col: number, row: number) => { n.col = col; n.row = row; taken.add(`${col},${row}`); };
  const rank = (n: ErArchNode) => (n.lane ? LANE_ORDER.indexOf(n.lane) : -1);
  const inFlow = (n: ErArchNode) => n.zone === "inside" && rank(n) >= 0 && n.lane !== "lakebase_app";
  const unplaced = nodes.filter((n) => n.zone === "inside" && !explicit.has(n.id));
  const flow = unplaced.filter(inFlow).sort((a, b) => rank(a) - rank(b));
  for (const n of flow) put(n, free(0), 0);
  const apps = unplaced.filter((n) => n.kind === "service" && !isGenie(n));
  const consumers = unplaced.filter((n) => n.kind === "consumer");
  for (const n of [...apps, ...consumers]) put(n, free(0), 0);
  const app = nodes.find((n) => n.zone === "inside" && n.kind === "service" && !isGenie(n));
  for (const n of unplaced.filter((x) => x.lane === "lakebase_app")) put(n, app ? free(1, app.col) : free(0), app ? 1 : 0);
  const last = nodes.filter(inFlow).sort((a, b) => rank(a) - rank(b)).pop();
  for (const n of unplaced.filter(isGenie)) put(n, free(1, last ? last.col : 1), 1);
  const done = new Set([...flow, ...apps, ...consumers]);
  for (const n of unplaced.filter((x) => !done.has(x) && x.lane !== "lakebase_app" && !isGenie(x))) put(n, free(1), 1);
  let row = 0;
  for (const n of nodes.filter((x) => x.zone === "outside" && !explicit.has(x.id))) { n.col = 0; n.row = row++; }
}

const FLOW_LABEL: Record<string, string> = { silver: "MDM crosswalk · FX → USD", gold: "weekly aggregates" };

function deriveArchitecture(tables: ErTable[], lanes: ErLane[]): { nodes: ErArchNode[]; edges: ErArchEdge[] } {
  const nodes: ErArchNode[] = [];
  for (const s of DEFAULT_SYSTEMS) {
    const d = SYSTEMS.find((x) => x.match.test(s.label))!;
    const targets = landingOf(d, tables);
    if (!targets.length) continue;
    nodes.push({ id: s.id, label: s.label, sub: s.sub, kind: "external", zone: "outside", col: 0, row: nodes.length, lane: null, products: [],
      logo: null, mono: monoOf(s.label), summary: d.summary, facts: d.facts, items: [], tables: null, rows: null, targets });
  }
  for (const l of lanes) {
    const ts = tables.filter((t) => t.lane === l.id);
    nodes.push({ id: l.id, label: l.title, sub: l.tag, kind: isLakebase(l.id) ? "store" : "layer", zone: "inside", col: 0, row: 0, lane: l.id,
      products: l.products, logo: null, mono: l.title.slice(0, 2), summary: l.meaning, facts: [{ label: "Tables", value: String(ts.length) }], items: [],
      tables: ts.length, rows: ts.every((t) => t.rowCount !== null) ? ts.reduce((n, t) => n + (t.rowCount ?? 0), 0) : null, targets: [] });
  }
  nodes.push({ id: "app", label: "Revenue Updates app", sub: "Databricks App · stryker-uc12-revenue-updates", kind: "service", zone: "inside", col: 0, row: 0,
    lane: null, products: ["databricks-apps"], logo: null, mono: "RU",
    summary: "Reads governed gold and the published digests, writes only its own Lakebase operational state", facts: [], items: [],
    tables: null, rows: null, targets: [] });
  place(nodes, new Set());
  const ids = new Set(nodes.map((n) => n.id));
  const edges: ErArchEdge[] = [];
  const add = (from: string, to: string, label: string, kind: string) => {
    if (ids.has(from) && ids.has(to)) edges.push({ id: `darch-${from}-${to}`, from, to, label, kind });
  };
  for (const n of nodes.filter((x) => x.zone === "outside")) add(n.id, lanes.find((l) => !isLakebase(l.id))?.id ?? "", "extract (native fields)", "flow");
  const flow = lanes.filter((l) => !isLakebase(l.id)).map((l) => l.id);
  flow.slice(1).forEach((id, i) => add(flow[i], id, FLOW_LABEL[id] ?? "feeds", "flow"));
  const lastFlow = flow[flow.length - 1];
  if (lastFlow) {
    add(lastFlow, "lakebase_app", "publish digest", "publish");
    add(lastFlow, "app", "reads", "flow");
  }
  add("app", "lakebase_app", "reads · governed writes", "write");
  return { nodes, edges };
}

// ── model ───────────────────────────────────────────────────────────────────────────────────────────────────
/** Normalise the /api/data-model payload (envelope `data`, or the envelope itself) into the generic ErModel. */
export function toErModel(payload: unknown): ErModel {
  let p = obj(payload);
  if (!("schemas" in p) && !("tables" in p) && "data" in p) p = obj(p.data);
  const { raw, schemas } = collectTables(p);
  const pkMap = obj(p.primary_keys);
  const derivedPk = { v: false };
  const tables = uniqueIds(raw.map((r) => toTable(r, pkMap, derivedPk)).filter((t): t is ErTable => !!t));
  const byId = new Map(tables.map((t) => [t.id, t]));
  const resolve = makeResolver(tables);
  const resolveUc = (ref: string): string | null => {
    const c = resolve(ref);
    return (c.find((t) => t.store === "uc") ?? c[0])?.id ?? null;
  };

  // lanes (bronze → silver → gold → Lakebase app schema, then anything unknown)
  const laneIds = [...new Set(tables.map((t) => t.lane))].sort((a, b) => {
    const ia = LANE_ORDER.indexOf(a), ib = LANE_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const lanes: ErLane[] = laneIds.map((id) => {
    const base = MEDALLION_LANES.find((l) => l.id === id) ?? fallbackLane(id);
    const store: Store = isLakebase(id) ? "lakebase" : "uc";
    const other: Store = store === "uc" ? "lakebase" : "uc";
    const schema = tables.find((t) => t.lane === id)?.schema ?? "";
    // a schema entry listed without its store still describes this lane when no table of the other store lives in it
    const info = schemas.get(schemaKey(store, schema))
      ?? (tables.some((t) => t.store === other && t.schema === schema) ? undefined : schemas.get(schemaKey(other, schema)));
    const storage = isLakebase(id) ? `Lakebase · ${schema}` : info?.full || schema || base.storage;
    // one UC schema holds bronze, silver and gold, so its comment does not describe a single lane
    const own = info?.comment && (isLakebase(id) || tables.every((t) => t.store !== store || t.schema !== schema || t.lane === id));
    return { ...base, meaning: own ? firstSentence(info!.comment) : base.meaning, storage };
  });

  // domains: declared by the payload ({name, description, tables}), else the tables' own domain, else one per layer
  let derivedDomains = false;
  let domains: ErDomain[] = [];
  const placed = new Set<string>();
  for (const d of arr(p.domains)) {
    const o = obj(d);
    const name = str(o.name) || str(o.id);
    const id = str(o.id) || slug(name);
    if (!id || domains.some((x) => x.id === id)) continue;
    const ts: string[] = [];
    for (const ref of arr(o.tables).map(String)) for (const t of resolve(ref)) if (!placed.has(t.id)) { placed.add(t.id); ts.push(t.id); }
    domains.push({ id, name, summary: str(o.description) || str(o.summary) || str(o.comment), tables: ts });
  }
  for (const t of tables) {
    if (placed.has(t.id)) continue;
    let d = t.domain ? domains.find((x) => x.id === t.domain || x.name === t.domain || x.id === slug(t.domain)) : undefined;
    if (!d && t.domain) {
      // the table names its domain but the payload did not declare it: the payload's own grouping, without a description
      d = { id: slug(t.domain) || t.domain, name: t.domain, summary: "", tables: [] };
      domains.push(d);
    }
    if (!d) {
      derivedDomains = true;
      const lane = lanes.find((l) => l.id === t.lane)!;
      const id = `layer:${t.lane}`;
      d = domains.find((x) => x.id === id);
      if (!d) {
        d = { id, name: `${lane.title} · ${t.schema}`, summary: lane.meaning, tables: [] };
        domains.push(d);
      }
    }
    d.tables.push(t.id);
    placed.add(t.id);
  }
  domains = domains.filter((d) => d.tables.length > 0);
  for (const d of domains) for (const t of d.tables) byId.get(t)!.domain = d.id;

  // relationships: declared (+ column-level fk), else derived by key names
  const cols = new Map(tables.map((t) => [t.id, new Set(t.columns.map((c) => c.name))]));
  const okEnd = (e: ErEnd) => byId.has(e.table) && e.columns.length > 0 && e.columns.every((c) => cols.get(e.table)!.has(c));
  const rels: ErRelationship[] = [];
  const relKeys = new Set<string>();
  const addRel = (from: { ref: string; columns: string[] }, to: { ref: string; columns: string[] }, label: string, kind: string, id?: string) => {
    const pair = pickPair(resolve(from.ref), resolve(to.ref));
    if (!pair) return;
    const r: ErRelationship = { id: id || `rel-${rels.length + 1}`, from: { table: pair[0].id, columns: from.columns }, to: { table: pair[1].id, columns: to.columns }, label, kind };
    const key = `${r.from.table}.${r.from.columns.join(",")}>${r.to.table}.${r.to.columns.join(",")}`;
    if (!okEnd(r.from) || !okEnd(r.to) || relKeys.has(key)) return;
    relKeys.add(key);
    rels.push(r);
  };
  for (const x of arr(p.relationships)) {
    if (Array.isArray(x)) {
      const [f, t, label] = x.map((v) => str(v));
      addRel(splitEnd(f), splitEnd(t), label, "");
      continue;
    }
    const o = obj(x);
    const from = str(o.from_table) ? { ref: str(o.from_table), columns: arr(o.from_columns).map(String) } : splitEnd(str(o.from));
    const to = str(o.to_table) ? { ref: str(o.to_table), columns: arr(o.to_columns).map(String) } : splitEnd(str(o.to));
    addRel(from, to, str(o.label), str(o.kind), str(o.id));
  }
  let columnFks = 0;
  for (const r of raw) {
    const name = (str(r.o.name) || str(r.o.table)).split(".").pop() ?? "";
    for (const c of arr(r.o.columns)) {
      const co = obj(c);
      const fk = typeof co.fk === "string" ? co.fk : str(obj(co.fk).table) ? `${str(obj(co.fk).table)}.${str(obj(co.fk).column)}` : "";
      if (!fk || !name) continue;
      columnFks += 1;
      const schema = r.schema || DEFAULT_SCHEMA[laneOf(r.layer, r.schema, name)] || "";
      addRel({ ref: schema ? `${schema}.${name}` : name, columns: [str(co.name)] }, splitEnd(fk), str(co.name), "column");
    }
  }
  const derivedRels = !Array.isArray(p.relationships) && columnFks === 0;
  const relationships = derivedRels ? deriveRelationships(tables) : rels;

  // architecture: declared (positions derived when the payload omits them), else derived from the lanes
  const a = obj(p.architecture);
  const explicit = new Set<string>();
  let extRow = 0;
  let nodes: ErArchNode[] = arr(a.nodes).map((n): ErArchNode | null => {
    const o = obj(n);
    const id = str(o.id);
    if (!id) return null;
    const rawKind = str(o.kind);
    const kind = KIND_MAP[rawKind] ?? "service";
    const zone = str(o.zone) === "outside" || kind === "external" ? "outside" : "inside";
    const label = str(o.label) || id;
    const sys = zone === "outside" ? SYSTEMS.find((s) => s.match.test(label)) : undefined;
    const laneRaw = str(o.lane);
    const lane = laneRaw ? laneOf(laneRaw) : "";
    const laneObj = lanes.find((l) => l.id === lane);
    const ts = laneObj ? tables.filter((t) => t.lane === lane) : [];
    const facts: ErFact[] = arr(o.facts).map((f) => ({ label: str(obj(f).label), value: str(obj(f).value) })).filter((f) => f.label && f.value);
    const col = num(o.col), row = num(o.row);
    if (col !== null && row !== null) explicit.add(id);
    const declaredTargets = arr(o.targets).map(String);
    return {
      id, label, sub: str(o.sublabel) || str(o.vendor) || str(o.sub), kind, zone,
      col: col ?? 0, row: row ?? (zone === "outside" ? extRow++ : 0), lane: laneObj ? lane : null,
      products: arr(o.products).length ? arr(o.products).map(String) : KIND_PRODUCTS[rawKind] ?? [], logo: str(o.logo) || null,
      mono: str(o.mono) || monoOf(label),
      summary: str(o.summary) || str(o.description) || sys?.summary || laneObj?.meaning || "",
      facts: facts.length ? facts : sys?.facts ?? (laneObj ? [{ label: "Tables", value: String(ts.length) }] : []),
      items: arr(o.items).map((v) => str(v)).filter(Boolean),
      tables: num(o.tables) ?? (laneObj ? ts.length : null),
      rows: num(o.rows) ?? (laneObj && ts.length && ts.every((t) => t.rowCount !== null) ? ts.reduce((s, t) => s + (t.rowCount ?? 0), 0) : null),
      targets: declaredTargets.length
        ? [...new Set(declaredTargets.map(resolveUc).filter((t): t is string => !!t))]
        : sys ? landingOf(sys, tables) : [],
    };
  }).filter((n): n is ErArchNode => !!n);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edgeIds = new Set<string>();
  let edges: ErArchEdge[] = arr(a.edges).map((e, i) => {
    const o = obj(e);
    const label = str(o.label);
    let id = str(o.id) || `arch-${str(o.from)}-${str(o.to)}`;
    if (edgeIds.has(id)) id = `${id}-${i}`;
    edgeIds.add(id);
    return { id, from: str(o.from), to: str(o.to), label, kind: edgeKind(label, str(o.kind)) };
  }).filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to) && e.from !== e.to);
  const derivedArch = nodes.length === 0;
  if (derivedArch) ({ nodes, edges } = deriveArchitecture(tables, lanes));
  else place(nodes, explicit);

  return {
    title: str(a.title) || "Revenue Updates — data model",
    boundary: str(a.boundary) || "Databricks",
    boundaryNote: "Unity Catalog governs bronze → silver → gold · the app writes only its own Lakebase schema · nothing is written back to NetSuite, Dynamics 365 or the MDM",
    tables, domains, relationships, lanes, architecture: { nodes, edges },
    derived: { domains: derivedDomains, relationships: derivedRels, architecture: derivedArch, primaryKeys: derivedPk.v },
    footnote: "Synthetic data · Teams/email delivery SIMULATED unless a webhook/SMTP is configured · logical foreign keys are documented, not enforced",
  };
}

/**
 * FKs by key names (fallback only): a `*_id` column points at a table that leads with that key — in the same store
 * when there is one; among several, the nearest upstream layer (a gold or Lakebase table points at silver, not bronze).
 */
function deriveRelationships(tables: ErTable[]): ErRelationship[] {
  const owners = new Map<string, ErTable[]>();
  for (const t of tables) if (t.primaryKey.length === 1) owners.set(t.primaryKey[0], [...(owners.get(t.primaryKey[0]) ?? []), t]);
  const at = (t: ErTable) => { const i = LANE_ORDER.indexOf(t.lane); return i < 0 ? 99 : i; };
  const out: ErRelationship[] = [];
  for (const t of tables) {
    for (const c of t.columns) {
      if (!/_id$/.test(c.name)) continue;
      // a table's own single key is not a reference
      if (t.primaryKey.length === 1 && t.primaryKey[0] === c.name) continue;
      const list = (owners.get(c.name) ?? []).filter((o) => o.id !== t.id);
      const same = list.filter((o) => o.store === t.store);
      const pool = same.length ? same : list;
      const upstream = pool.filter((o) => o.store !== t.store || at(o) <= at(t));
      const owner = pool.length === 1 ? pool[0] : [...upstream].sort((a, b) => at(b) - at(a))[0];
      if (!owner) continue;
      out.push({ id: `drel-${out.length + 1}`, from: { table: t.id, columns: [c.name] }, to: { table: owner.id, columns: [c.name] },
        label: c.name, kind: "derived" });
    }
  }
  return out;
}
