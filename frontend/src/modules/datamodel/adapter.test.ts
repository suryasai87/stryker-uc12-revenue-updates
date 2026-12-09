import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/data-model.json";
import { humanize, inferPrimaryKey, laneOf, parseEnd, toErModel } from "./adapter";
import { cardinalityText, relationsOf } from "./relations";

const S = "stryker_uc12_revenue_updates";
const CATALOG = "serverless_stable_bico5u_catalog";
const id = (t: string) => `${S}.${t}`;
const clone = () => JSON.parse(JSON.stringify(fixture)) as Record<string, unknown>;

/** The payload without the additive ER fields (what an older backend returns): no domains, keys, FKs or architecture. */
function v1Payload(): unknown {
  const d = clone();
  delete d.domains;
  delete d.relationships;
  delete d.architecture;
  delete d.primary_keys;
  for (const t of d.tables as Record<string, unknown>[]) { delete t.primary_key; delete t.domain; }
  return d;
}

const MINIMAL = {
  tables: [
    { name: "silver_channel", layer: "silver", columns: [{ name: "golden_channel_id", type: "STRING" }, { name: "region", type: "STRING" }] },
    { name: "bronze_mdm_contract", layer: "bronze", columns: [{ name: "contract_id", type: "STRING" }, { name: "golden_channel_id", type: "STRING" }] },
    { name: "bronze_mdm_region_hierarchy", layer: "bronze", columns: [{ name: "country_iso2", type: "STRING" }, { name: "region", type: "STRING" }] },
    { name: "watch_item", layer: "lakebase_app", columns: [{ name: "item_id", type: "TEXT" }, { name: "golden_channel_id", type: "TEXT" }] },
  ],
};

describe("toErModel — full /api/data-model payload", () => {
  const m = toErModel(fixture);

  it("reads every Unity Catalog and Lakebase table into its lane by the explicit layer, with keys and plain names", () => {
    expect(m.tables).toHaveLength(35);
    expect(m.tables.filter((t) => t.store === "lakebase")).toHaveLength(12);
    expect(new Set(m.tables.map((t) => t.id)).size).toBe(35);
    expect(m.tables.some((t) => t.id.startsWith("lakebase:"))).toBe(false); // no schema.table clash in this app
    expect(m.lanes.map((l) => l.id)).toEqual(["bronze", "silver", "gold", "lakebase_app"]);
    expect(m.tables.find((t) => t.id === id("silver_channel"))).toMatchObject({
      name: "silver_channel", label: "Golden channels (conformed)", lane: "silver", store: "uc", domain: "channel-identity",
      primaryKey: ["golden_channel_id"], pkSource: "declared", fullName: `${CATALOG}.${S}.silver_channel`, rowCount: 78,
    });
    expect(m.tables.find((t) => t.id === id("digest"))).toMatchObject({
      label: "Published digests", lane: "lakebase_app", store: "lakebase", domain: "weekly-update",
      fullName: `databricks_postgres.${S}.digest`,
    });
    expect(m.tables.find((t) => t.id === id("role_grant"))!.primaryKey).toEqual(["email", "role"]);
    expect(m.tables.find((t) => t.id === id("bronze_d365_custtable"))!.primaryKey).toEqual(["ACCOUNTNUM", "DATAAREAID"]);
    expect(m.tables.find((t) => t.id === id("bronze_netsuite_customer"))!.columns[0]).toMatchObject({ name: "id", pk: true, nullable: false });
    expect(m.tables.filter((t) => t.lane === "bronze").every((t) => t.rowCount !== null && t.rowCount <= 100)).toBe(true);
    // the two schemas share a name: the Lakebase schema comment describes its lane, the UC one (three lanes) does not
    expect(m.lanes.find((l) => l.id === "lakebase_app")).toMatchObject({
      meaning: "The app's operational state: digests, watch items + triage events, Teams outbox, alert rules, chat, agent runs, roles and audit.",
      storage: `Lakebase · ${S}`,
    });
    expect(m.lanes.find((l) => l.id === "gold")).toMatchObject({
      meaning: "Weekly channel revenue, scorecard, weekly update facts and DQ results", storage: `${CATALOG}.${S}`,
    });
  });

  it("takes the declared domains, relationships and architecture as-is (nothing derived)", () => {
    expect(m.derived).toEqual({ domains: false, relationships: false, architecture: false, primaryKeys: false });
    expect(m.domains.map((d) => d.id)).toEqual(["channel-identity", "revenue-lines", "contracts-compliance", "data-quality",
      "weekly-update", "watch-items-triage", "alerting-teams", "chat-roles-audit"]);
    expect(m.domains[0]).toMatchObject({ name: "Channel identity" });
    expect(m.domains[0].summary).toMatch(/^Golden selling channels/);
    const all = m.domains.flatMap((d) => d.tables);
    expect(all).toHaveLength(35);
    expect(new Set(all).size).toBe(35);
    expect(m.relationships).toHaveLength(40);
    expect(m.title).toBe("Revenue Updates — data model");
    expect(m.footnote).toBe("Synthetic data · Teams/email delivery SIMULATED unless a webhook/SMTP is configured · logical foreign keys are documented, not enforced");
  });

  it("resolves composite D365 keys, crosswalk source keys and links across the two stores", () => {
    const by = (label: string) => m.relationships.find((r) => r.label === label)!;
    expect(by("invoice account")).toMatchObject({
      from: { table: id("bronze_d365_custinvoicejour"), columns: ["INVOICEACCOUNT", "DATAAREAID"] },
      to: { table: id("bronze_d365_custtable"), columns: ["ACCOUNTNUM", "DATAAREAID"] },
    });
    expect(by("crosswalk source key (NETSUITE)")).toMatchObject({ from: { table: id("bronze_mdm_xref"), columns: ["source_key"] }, to: { table: id("bronze_netsuite_customer") } });
    expect(by("MDM crosswalk lookup").to).toEqual({ table: id("silver_channel_xref"), columns: ["source_system", "source_key"] });
    expect(by("published from gold facts")).toMatchObject({ from: { table: id("digest_item") }, to: { table: id("gold_weekly_update_facts"), columns: ["item_key"] } });
    expect(by("explains digest item").to).toEqual({ table: id("digest_item"), columns: ["digest_id", "item_key"] });
    const card = new Map(relationsOf(m).map((r) => [r.label, cardinalityText(r)]));
    expect(card.get("line of invoice")).toBe("N:1");
    expect(card.get("conformed golden record")).toBe("1:1");
    expect(card.get("item of digest")).toBe("N:1");
  });

  it("places the architecture: systems of record outside, bronze → silver → gold → app → Teams on one row, Genie and Lakebase below", () => {
    const at = (n: string) => m.architecture.nodes.find((x) => x.id === n)!;
    expect(m.architecture.nodes.map((n) => n.id)).toEqual(["netsuite", "d365", "mdm", "uc_bronze", "uc_silver", "uc_gold", "app", "teams", "genie", "lb_app"]);
    expect(at("netsuite")).toMatchObject({ zone: "outside", kind: "external", col: 0, row: 0, label: "Oracle NetSuite",
      sub: "subsidiaries · customers/partners · invoices & credit memos" });
    expect(at("netsuite").targets).toEqual(["subsidiary", "customer", "transaction", "transactionline"].map((t) => id(`bronze_netsuite_${t}`)));
    // summary and read / write facts come from the adapter when the payload does not carry them
    expect(at("netsuite").summary).toMatch(/Americas and APAC/);
    expect(Object.fromEntries(at("d365").facts.map((f) => [f.label, f.value]))).toMatchObject({ "App writes": "Nothing", "Write-back": "No" });
    expect(at("mdm").targets).toHaveLength(6);
    expect(at("mdm").facts.find((f) => f.label === "App writes")!.value).toMatch(/^Nothing/);
    expect(["uc_bronze", "uc_silver", "uc_gold", "app", "teams", "genie", "lb_app"].map((n) => [at(n).col, at(n).row]))
      .toEqual([[1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [3, 1], [4, 1]]);
    expect(at("uc_gold")).toMatchObject({ lane: "gold", kind: "layer", tables: 4, products: ["unity-catalog", "delta-lake"] });
    expect(at("lb_app")).toMatchObject({ lane: "lakebase_app", kind: "store", tables: 12, products: ["lakebase"] });
    expect(at("app")).toMatchObject({ kind: "service", lane: null, products: ["databricks-apps"], sub: "Databricks App · stryker-uc12-revenue-updates" });
    expect(at("genie")).toMatchObject({ kind: "service", zone: "inside", products: ["genie"] });
    expect(at("teams")).toMatchObject({ kind: "consumer", zone: "inside", products: [] });
    expect(m.architecture.edges).toHaveLength(11);
    const edge = (f: string, t: string) => m.architecture.edges.find((e) => e.from === f && e.to === t)!;
    expect(edge("uc_gold", "lb_app").kind).toBe("publish");
    expect(edge("app", "lb_app").kind).toBe("write");
    expect(edge("app", "teams")).toMatchObject({ label: "Adaptive Card → Teams (SIMULATED)", kind: "flow" });
  });

  it("derives the same grid when the payload leaves out col / row", () => {
    const d = clone();
    for (const n of (d.architecture as { nodes: Record<string, unknown>[] }).nodes) { delete n.col; delete n.row; }
    const pos = (x: ReturnType<typeof toErModel>) => x.architecture.nodes.map((n) => `${n.id}@${n.col},${n.row}`);
    expect(pos(toErModel(d))).toEqual(pos(m));
  });
});

describe("toErModel — degraded payloads never crash", () => {
  it("v1 payload (no domains / relationships / architecture / keys): derives them and says so", () => {
    const m = toErModel(v1Payload());
    expect(m.tables).toHaveLength(35);
    expect(m.derived).toEqual({ domains: true, relationships: true, architecture: true, primaryKeys: true });
    expect(m.domains.map((d) => d.id)).toEqual(["layer:bronze", "layer:silver", "layer:gold", "layer:lakebase_app"]);
    expect(m.domains.flatMap((d) => d.tables).sort()).toEqual(m.tables.map((t) => t.id).sort());
    expect(m.tables.find((t) => t.id === id("watch_item"))!.primaryKey).toEqual(["item_id"]);
    expect(m.tables.find((t) => t.id === id("gold_channel_scorecard"))!.primaryKey).toEqual([]);
    const link = (f: string, c: string) => m.relationships.find((r) => r.from.table === id(f) && r.from.columns[0] === c)?.to.table;
    expect(link("watch_item_event", "item_id")).toBe(id("watch_item"));
    // a key owned by bronze and silver: bronze points within bronze, gold and Lakebase point at silver
    expect(link("bronze_mdm_contract", "golden_channel_id")).toBe(id("bronze_mdm_channel_golden"));
    expect(link("gold_channel_scorecard", "golden_channel_id")).toBe(id("silver_channel"));
    expect(link("watch_item", "golden_channel_id")).toBe(id("silver_channel"));
    expect(link("silver_channel", "golden_channel_id")).toBeUndefined(); // its own key is not a reference
    expect(m.architecture.nodes.map((n) => n.id)).toEqual(["netsuite", "d365", "mdm", "bronze", "silver", "gold", "lakebase_app", "app"]);
    expect(m.architecture.nodes.find((n) => n.id === "d365")!.targets).toEqual(["custtable", "custinvoicejour", "custinvoicetrans"].map((t) => id(`bronze_d365_${t}`)));
    expect(m.architecture.edges.map((e) => `${e.from}>${e.to}`)).toEqual(["netsuite>bronze", "d365>bronze", "mdm>bronze", "bronze>silver", "silver>gold",
      "gold>lakebase_app", "gold>app", "app>lakebase_app"]);
    expect(m.architecture.nodes.filter((n) => n.zone === "inside").map((n) => `${n.id}@${n.col},${n.row}`))
      .toEqual(["bronze@1,0", "silver@2,0", "gold@3,0", "lakebase_app@4,1", "app@4,0"]);
  });

  it("no domains list but a domain on every table: one domain per table domain, not per layer", () => {
    const d = clone();
    delete d.domains;
    const m = toErModel(d);
    expect(m.derived.domains).toBe(false);
    expect(m.domains.map((x) => x.id)).toEqual(["channel-identity", "revenue-lines", "contracts-compliance", "data-quality",
      "weekly-update", "watch-items-triage", "alerting-teams", "chat-roles-audit"]);
    expect(m.domains.find((x) => x.id === "weekly-update")!.tables).toEqual(["gold_channel_scorecard", "gold_weekly_update_facts", "digest", "digest_item"].map(id));
  });

  it("minimal payload (no schema field): default schema, lanes, inferred keys, derived FKs and per-layer domains", () => {
    const m = toErModel(MINIMAL);
    expect(m.tables.map((t) => t.id)).toEqual(["silver_channel", "bronze_mdm_contract", "bronze_mdm_region_hierarchy", "watch_item"].map(id));
    expect(m.lanes.map((l) => l.id)).toEqual(["bronze", "silver", "lakebase_app"]);
    expect(m.tables.find((t) => t.id === id("silver_channel"))!.primaryKey).toEqual(["golden_channel_id"]);
    expect(m.tables.find((t) => t.id === id("bronze_mdm_region_hierarchy"))!.primaryKey).toEqual([]);
    expect(m.relationships.map((r) => `${r.from.table}.${r.from.columns} → ${r.to.table}`)).toEqual([
      `${id("bronze_mdm_contract")}.golden_channel_id → ${id("silver_channel")}`,
      `${id("watch_item")}.golden_channel_id → ${id("silver_channel")}`,
    ]);
    expect(m.domains.map((d) => d.name)).toEqual([`Silver · ${S}`, `Bronze · ${S}`, `Lakebase app schema · ${S}`]);
    // only the systems whose landing tables exist are drawn outside the boundary
    expect(m.architecture.nodes.filter((n) => n.zone === "outside").map((n) => n.id)).toEqual(["mdm"]);
  });

  it("a Unity Catalog and a Lakebase table with the same schema.table get distinct ids and resolve by store", () => {
    const m = toErModel({
      schemas: [{ name: S, comment: "UC medallion. More.", full_name: `${CATALOG}.${S}` },
        { name: S, comment: "Lakebase operational state. More.", full_name: `databricks_postgres.${S}`, layer: "lakebase_app" }],
      tables: [
        { name: "watch_item", schema: S, layer: "gold", full_name: `${CATALOG}.${S}.watch_item`, columns: [{ name: "item_id", type: "STRING" }] },
        { name: "watch_item", schema: S, layer: "lakebase_app", full_name: `databricks_postgres.${S}.watch_item`, columns: [{ name: "item_id", type: "TEXT" }] },
        { name: "watch_item_event", schema: S, layer: "lakebase_app", columns: [{ name: "event_id", type: "TEXT" }, { name: "item_id", type: "TEXT" }] },
      ],
      domains: [{ name: "Watch", tables: [id("watch_item"), id("watch_item_event")] }],
      relationships: [
        { from: id("watch_item_event.item_id"), to: id("watch_item.item_id"), label: "event of item" },
        { from: `databricks_postgres.${S}.watch_item.item_id`, to: `${CATALOG}.${S}.watch_item.item_id`, label: "copy of" },
      ],
    });
    expect(m.tables.map((t) => t.id)).toEqual([id("watch_item"), `lakebase:${id("watch_item")}`, id("watch_item_event")]);
    expect(m.relationships.map((r) => `${r.label}: ${r.from.table} → ${r.to.table}`)).toEqual([
      `event of item: ${id("watch_item_event")} → lakebase:${id("watch_item")}`,
      `copy of: lakebase:${id("watch_item")} → ${id("watch_item")}`,
    ]);
    expect(m.domains).toHaveLength(1);
    expect(m.domains[0].tables).toHaveLength(3);
    expect(m.lanes.map((l) => [l.id, l.meaning, l.storage])).toEqual([
      ["gold", "UC medallion.", `${CATALOG}.${S}`],
      ["lakebase_app", "Lakebase operational state.", `Lakebase · ${S}`],
    ]);
  });

  it("garbage, envelopes, column-level FKs and bad relationships", () => {
    for (const bad of [null, undefined, "x", 42, [], { schemas: 5 }, { tables: "nope" }, { lakebase: "nope" }]) {
      const m = toErModel(bad);
      expect(m.tables).toEqual([]);
      expect(m.domains).toEqual([]);
    }
    expect(toErModel({ data: MINIMAL, source: "synthetic" }).tables).toHaveLength(4);
    const withFk = toErModel({ tables: [MINIMAL.tables[0], { ...MINIMAL.tables[3], columns: [{ name: "item_id", type: "TEXT" },
      { name: "golden_channel_id", type: "TEXT", fk: "silver_channel.golden_channel_id" }] }] });
    expect(withFk.derived.relationships).toBe(false);
    expect(withFk.relationships).toEqual([expect.objectContaining({
      from: { table: id("watch_item"), columns: ["golden_channel_id"] }, to: { table: id("silver_channel"), columns: ["golden_channel_id"] },
    })]);
    // relationships naming unknown tables or columns are dropped, not drawn
    const r = toErModel({ ...MINIMAL, relationships: [{ from: "watch_item.nope", to: "silver_channel.golden_channel_id", label: "x" },
      ["watch_item.item_id", "missing.table.id", "y"]] });
    expect(r.relationships).toEqual([]);
    expect(r.derived.relationships).toBe(false);
  });
});

describe("adapter helpers", () => {
  it("parses ends, maps layers to lanes, infers keys and humanizes names", () => {
    expect(parseEnd(`${S}.agent_run.(digest_id, item_key)`)).toEqual({ table: id("agent_run"), columns: ["digest_id", "item_key"] });
    expect(parseEnd("watch_item.item_id", new Set([id("watch_item")]))).toEqual({ table: id("watch_item"), columns: ["item_id"] });
    expect(laneOf("lakebase_app")).toBe("lakebase_app");
    expect(laneOf("Lakebase app")).toBe("lakebase_app");
    expect(laneOf("", "databricks_postgres")).toBe("lakebase_app");
    expect(laneOf("", S, "silver_revenue_line")).toBe("silver");
    expect(laneOf("", S, "digest")).toBe("lakebase_app");
    expect(laneOf("", S, "mystery")).toBe("other");
    expect(inferPrimaryKey([{ name: "item_id" }, { name: "title" }])).toEqual(["item_id"]);
    expect(inferPrimaryKey([{ name: "week_start" }, { name: "golden_channel_id" }])).toEqual([]);
    expect(humanize("gold_channel_scorecard")).toBe("Channel scorecard");
    expect(humanize("outbox_message")).toBe("Outbox message");
  });
});
