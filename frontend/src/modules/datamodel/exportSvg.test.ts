import { describe, expect, it, vi } from "vitest";
import fixture from "./__fixtures__/data-model.json";
import { fakeDownloads, fakeRaster } from "./__fixtures__/raster";
import { toErModel } from "./adapter";
import { exportLevel, logosUsed, renderErSvg, svgToPngBlob } from "./exportSvg";
import { layoutEr } from "./layout";
import { LEVELS } from "./types";

const model = toErModel(fixture);
const LOGO = "data:image/png;base64,iVBORw0KGgo=";
const PREFIX = "stryker-uc12-revenue-updates-data-model";

describe("SVG export", () => {
  it("every level renders a standalone, well-formed SVG", () => {
    for (const level of LEVELS) {
      const L = layoutEr(model, level);
      const svg = renderErSvg(L, model, { animated: true, logos: { "unity-catalog": LOGO, databricks: LOGO } });
      const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
      expect(doc.getElementsByTagName("parsererror"), level).toHaveLength(0);
      expect(svg.startsWith("<?xml")).toBe(true);
      expect(/viewBox="0 0 [\d.]+ [\d.]+"/.test(svg)).toBe(true);
      expect(doc.getElementsByTagName("animateMotion").length).toBe(L.edges.length);
      // each logo is embedded once, as a <symbol> (href + xlink:href for editors), and referenced by <use>
      expect(doc.getElementsByTagName("symbol")).toHaveLength(2);
      expect(svg.split(LOGO).length - 1).toBe(4);
      expect(doc.getElementsByTagName("use").length).toBeGreaterThan(1);
    }
  });

  it("names every table at the Entities and Columns levels, the systems at Architecture", () => {
    for (const level of ["entity", "column"] as const) {
      const svg = renderErSvg(layoutEr(model, level), model);
      for (const t of model.tables) expect(svg, `${level} ${t.name}`).toContain(`>${t.name.length > 30 ? t.name.slice(0, 26) : t.name}`);
      expect(svg).not.toContain("animateMotion"); // static unless asked
    }
    const arch = renderErSvg(layoutEr(model, "architecture"), model);
    // long labels are ellipsised to the box width; the full name is in the canvas tooltip and the drawer
    for (const n of ["Oracle NetSuite", "Microsoft Dynamics", "Global MDM", "Lakebase app schema", "Genie space", "Teams &amp; email", "Revenue Updates app"]) {
      expect(arch).toContain(n);
    }
    expect(arch).toContain(">Genie over gold");
    expect(arch).toContain("publish digest");
    expect(arch).toContain("SIMULATED");
    const dom = renderErSvg(layoutEr(model, "domain"), model);
    for (const d of model.domains) expect(dom).toContain(d.name.split(" ")[0]);
    expect(dom).toContain(model.footnote);
  });

  it("asks only for logos that ship with the module", () => {
    const names = logosUsed(layoutEr(model, "architecture"));
    expect(names).toEqual(expect.arrayContaining(["databricks", "unity-catalog", "delta-lake", "lakebase", "databricks-apps", "genie"]));
    expect(names).not.toContain("netsuite");
  });
});

describe("PNG export", () => {
  it("rasterises the SVG at 2× its viewBox", async () => {
    const { ctx, sizes } = fakeRaster();
    const svg = renderErSvg(layoutEr(model, "domain"), model);
    const [, vw, vh] = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg)!.map(Number);
    const blob = await svgToPngBlob(svg, 2);
    expect(blob.type).toBe("image/png");
    expect(sizes[0]).toEqual([Math.round(vw * 2), Math.round(vh * 2)]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("steps the scale down when the browser refuses a canvas that large", async () => {
    const { sizes } = fakeRaster([null, null]);
    const blob = await svgToPngBlob(renderErSvg(layoutEr(model, "column"), model), 2);
    expect(blob.type).toBe("image/png");
    expect(sizes).toHaveLength(3);
    expect(sizes[2][0]).toBeLessThan(sizes[0][0]);
  });

  it("exportLevel names the file <prefix>-<level>, downloads it and revokes the object URL", async () => {
    fakeRaster();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const { saved, revoked } = fakeDownloads();
    const svg = await exportLevel("svg", layoutEr(model, "entity"), model, { prefix: PREFIX });
    expect(svg.filename).toBe(`${PREFIX}-entities.svg`);
    expect(saved[0].name).toBe(svg.filename);
    expect(await saved[0].blob.text()).toContain("watch_item_event");
    const png = await exportLevel("png", layoutEr(model, "column"), model, { prefix: PREFIX });
    expect(png.filename).toBe(`${PREFIX}-columns.png`);
    expect(saved[1]).toMatchObject({ name: png.filename });
    expect(saved[1].blob.type).toBe("image/png");
    await vi.waitFor(() => expect(revoked).toEqual(["blob:x-1", "blob:x-2"]), { timeout: 4000, interval: 100 });
  });
});
