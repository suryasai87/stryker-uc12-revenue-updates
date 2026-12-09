import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/data-model.json";
import { toErModel } from "./adapter";
import { DIMS, clearPoint, curve, endMarker, focusOf, gridOf, layoutEr, type Rect } from "./layout";
import { LEVELS } from "./types";

const model = toErModel(fixture);
const S = "stryker_uc12_revenue_updates";
const inside = (a: Rect, b: Rect) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5;
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const pairs = <T,>(xs: T[]) => xs.flatMap((a, i) => xs.slice(i + 1).map((b) => [a, b] as const));

describe("deterministic layout", () => {
  it("the same model always produces the identical drawing at every level (no randomness, no measuring)", () => {
    for (const level of LEVELS) {
      const a = JSON.stringify(layoutEr(model, level));
      const b = JSON.stringify(layoutEr(toErModel(JSON.parse(JSON.stringify(fixture))), level));
      expect(a, level).toBe(b);
    }
    // and is pinned to the declared grid: architecture positions follow (col, row) × DIMS exactly
    const arch = layoutEr(model, "architecture");
    const A = DIMS.arch;
    const x0 = A.extW + A.toBoundary + DIMS.boundaryPad + 8, y0 = DIMS.boundaryHeadH + 10;
    const step = A.nodeW + A.gapX, down = A.nodeH + A.gapY;
    const at = (id: string) => arch.arch.find((b) => b.node.id === id)!;
    expect([at("uc_bronze").x, at("uc_bronze").y]).toEqual([x0, y0]);
    expect([at("uc_gold").x, at("uc_gold").y]).toEqual([x0 + 2 * step, y0]);
    expect([at("teams").x, at("teams").y]).toEqual([x0 + 4 * step, y0]);
    expect([at("genie").x, at("genie").y]).toEqual([x0 + 2 * step, y0 + down]);
    expect([at("lb_app").x, at("lb_app").y]).toEqual([x0 + 3 * step, y0 + down]);
    expect(at("netsuite").x).toBe(0);
  });

  it("shares one lanes × domain-columns grid: first-fit columns whose lane spans never collide", () => {
    const g = gridOf(model);
    expect(g.lanes.map((l) => l.id)).toEqual(["bronze", "silver", "gold", "lakebase_app"]);
    expect(g.spans.get("channel-identity")).toEqual([0, 1]);
    expect(g.spans.get("revenue-lines")).toEqual([0, 2]);
    expect(g.spans.get("data-quality")).toEqual([1, 2]);
    expect(g.spans.get("weekly-update")).toEqual([2, 3]);
    expect(g.spans.get("watch-items-triage")).toEqual([3, 3]);
    // the Lakebase-only domains reuse the columns of the domains that end above them
    expect(Object.fromEntries(g.colOf)).toEqual({
      "channel-identity": 0, "revenue-lines": 1, "contracts-compliance": 2, "data-quality": 3,
      "weekly-update": 0, "watch-items-triage": 1, "alerting-teams": 2, "chat-roles-audit": 3,
    });
    expect(g.ncols).toBe(4);
    for (const [a, b] of pairs([...g.colOf.keys()])) {
      if (g.colOf.get(a) !== g.colOf.get(b)) continue;
      const [a0, a1] = g.spans.get(a)!, [b0, b1] = g.spans.get(b)!;
      expect(a0 <= b1 && b0 <= a1, `${a} and ${b} share a column`).toBe(false);
    }
  });
});

describe("Domains / Entities / Columns", () => {
  it("domain boxes: one per domain, inside the boundary, spanning exactly their lanes, never overlapping", () => {
    const L = layoutEr(model, "domain");
    expect(L.domains.map((d) => d.domain.id)).toEqual(model.domains.map((d) => d.id));
    for (const d of L.domains) {
      expect(inside(d, L.boundary), d.domain.id).toBe(true);
      const top = L.lanes[d.rowFrom], bottom = L.lanes[d.rowTo];
      expect(d.y).toBeGreaterThanOrEqual(top.y);
      expect(d.y + d.h).toBeLessThanOrEqual(bottom.y + bottom.h);
      expect(d.segments.map((s) => s.tables.length).reduce((n, x) => n + x, 0)).toBe(d.tables.length);
    }
    for (const [a, b] of pairs(L.domains)) expect(overlap(a, b), `${a.domain.id} vs ${b.domain.id}`).toBe(false);
    expect(L.edges.filter((e) => e.kind === "domain").every((e) => e.count >= 1 && e.markers.length === 2)).toBe(true);
    expect(L.externals.map((x) => x.node.id)).toEqual(["netsuite", "d365", "mdm"]);
    for (const x of L.externals) expect(overlap(x, L.boundary), x.node.id).toBe(false);
  });

  it("entities sit in their lane band and their domain's grid column (the zoom from a domain box lands on its entities)", () => {
    const D = layoutEr(model, "domain");
    for (const level of ["entity", "column"] as const) {
      const L = layoutEr(model, level);
      expect(L.tables).toHaveLength(35);
      for (const t of L.tables) {
        const lane = L.lanes.find((l) => l.lane.id === t.table.lane)!;
        expect(inside(t, lane), `${level} ${t.table.id}`).toBe(true);
        expect(t.col).toBe(D.domains.find((d) => d.domain.id === t.table.domain)!.col);
      }
      for (const [a, b] of pairs(L.tables)) expect(overlap(a, b), `${level} ${a.table.id} vs ${b.table.id}`).toBe(false);
      const fk = L.edges.filter((e) => e.kind === "fk");
      expect(fk).toHaveLength(model.relationships.length);
      expect(fk.every((e) => e.markers.length === 2 && e.d.startsWith("M"))).toBe(true);
      const ext = L.edges.filter((e) => e.kind === "external");
      expect(ext.length).toBeGreaterThan(0);
      expect(ext.every((e) => e.dashed)).toBe(true);
    }
    // column detail: heights follow the column count
    const C = layoutEr(model, "column");
    const watch = C.tables.find((t) => t.table.id === `${S}.watch_item`)!;
    expect(watch.table.columns).toHaveLength(22);
    expect(watch.h).toBe(42 + watch.table.columns.length * 19 + 8);
  });

  it("architecture: systems of record outside the boundary, components inside on their grid, arrowed flows", () => {
    const L = layoutEr(model, "architecture");
    const out = L.arch.filter((b) => b.node.zone === "outside");
    const inn = L.arch.filter((b) => b.node.zone === "inside");
    expect(out.map((b) => b.node.id)).toEqual(["netsuite", "d365", "mdm"]);
    for (const b of out) expect(b.x + b.w).toBeLessThan(L.boundary.x);
    for (const b of inn) expect(inside(b, L.boundary), b.node.id).toBe(true);
    for (const [a, b] of pairs(L.arch)) expect(overlap(a, b), `${a.node.id} vs ${b.node.id}`).toBe(false);
    const byId = new Map(L.arch.map((b) => [b.node.id, b]));
    const x = (id: string) => byId.get(id)!.x, y = (id: string) => byId.get(id)!.y;
    expect(x("uc_silver")).toBeGreaterThan(x("uc_bronze"));
    expect(x("uc_gold")).toBeGreaterThan(x("uc_silver"));
    expect(x("app")).toBeGreaterThan(x("uc_gold"));
    expect(x("teams")).toBeGreaterThan(x("app"));
    expect(y("lb_app")).toBeGreaterThan(y("app"));
    expect(y("genie")).toBeGreaterThan(y("uc_gold"));
    expect(L.edges).toHaveLength(model.architecture.edges.length);
    expect(L.edges.every((e) => e.markers.length === 1 && e.markers[0].fill && e.showLabel)).toBe(true);
    expect(L.edges.filter((e) => e.kind === "external").map((e) => e.from)).toEqual(["a:netsuite", "a:d365", "a:mdm"]);
    expect(L.edges.find((e) => e.id === "arch-uc_gold-lb_app")!).toMatchObject({ flow: "publish", d: expect.stringMatching(/^M[\d.]+,[\d.]+ C/) });
    expect(L.edges.find((e) => e.id === "arch-app-lb_app")!.flow).toBe("write");
  });
});

describe("focus", () => {
  it("zoom targets: a lane's domains, a domain's entities, a table with room around it", () => {
    const D = layoutEr(model, "domain");
    const lane = focusOf(D, { lane: "gold" });
    expect(lane.keys!.has("l:gold") && lane.keys!.has("d:weekly-update") && lane.keys!.has("d:revenue-lines")).toBe(true);
    expect(lane.keys!.has("d:channel-identity")).toBe(false);
    expect(lane.rect).not.toBeNull();
    expect(focusOf(D, { domain: "watch-items-triage" }).rect).toBeNull(); // zooming out keeps the whole level, highlighted
    const E = layoutEr(model, "entity");
    const dom = focusOf(E, { domain: "alerting-teams" });
    const alerting = E.tables.filter((t) => t.table.domain === "alerting-teams");
    expect(alerting).toHaveLength(4);
    for (const t of alerting) { expect(dom.keys!.has(t.key)).toBe(true); expect(inside(t, dom.rect!)).toBe(true); }
    const C = layoutEr(model, "column");
    const t = focusOf(C, { domain: "watch-items-triage", table: `${S}.watch_item` });
    const box = C.tables.find((x) => x.table.id === `${S}.watch_item`)!;
    expect(inside(box, t.rect!)).toBe(true);
    expect(t.keys!.has(`t:${S}.watch_item_event`)).toBe(true); // its neighbours stay bright
    expect(t.keys!.has(`t:${S}.alert_rule`)).toBe(true);
    expect(focusOf(C, {})).toEqual({ keys: null, rect: null });
  });
});

describe("geometry", () => {
  it("curves leave and enter perpendicular; markers tell one from many; labels avoid boxes", () => {
    const c = curve({ x: 0, y: 0 }, "r", { x: 200, y: 100 }, "l");
    expect(c.p[1].y).toBe(0);
    expect(c.p[1].x).toBeGreaterThan(0);
    expect(c.p[2].x).toBeLessThan(200);
    expect(c.at(0)).toEqual({ x: 0, y: 0 });
    expect(endMarker({ x: 0, y: 0 }, "r", true).d.match(/M/g)).toHaveLength(3);
    expect(endMarker({ x: 0, y: 0 }, "r", false).d.match(/M/g)).toHaveLength(1);
    const mid = c.at(0.5);
    const p = clearPoint(c, [{ x: mid.x - 20, y: mid.y - 20, w: 40, h: 40 }]);
    expect(Math.hypot(p.x - mid.x, p.y - mid.y)).toBeGreaterThan(20);
  });
});
