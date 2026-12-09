import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import fixture from "../../modules/datamodel/__fixtures__/data-model.json";
import { env, renderWithApp, stubFetch } from "../../test/render";
import DataModel from "./DataModel";

const SLOW = { timeout: 8000 };
/** The React Flow canvas mounts per level; under a parallel run a multi-level walk needs more than the 5 s default. */
const CANVAS_TEST_MS = 20_000;
const S = "stryker_uc12_revenue_updates";
const search = (list: HTMLElement) => within(list).getByRole("searchbox", { name: "Filter tables and columns" });

describe("Data model page", { timeout: CANVAS_TEST_MS }, () => {
  it("mounts the ER explorer and the per-domain table list from GET /api/data-model", async () => {
    const { calls } = stubFetch({ "/api/data-model": env(fixture) });
    renderWithApp(<DataModel />);
    await waitFor(() => expect(screen.getByTestId("erd-canvas")).toHaveAttribute("data-level", "architecture"), SLOW);
    expect(calls).toContain("GET /api/data-model");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Data model");
    expect(screen.getByTestId("page-header")).toHaveTextContent("Operate");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "lakebase");
    expect(screen.getByTestId("er-counts")).toHaveTextContent("35 tables · 8 domains · 40 relationships");
    for (const l of ["Architecture", "Domains", "Entities", "Columns"]) expect(screen.getByRole("radio", { name: l })).toBeInTheDocument();
    expect(screen.getByTestId("erd-export-svg")).toBeInTheDocument();
    expect(screen.getByTestId("erd-export-png")).toBeInTheDocument();

    const list = screen.getByTestId("table-list");
    expect(list).toHaveTextContent("35 tables in 8 domains");
    const identity = within(list).getByTestId("domain-channel-identity");
    expect(identity).toHaveTextContent("Channel identity");
    const regions = within(identity).getAllByTestId("table-row").find((r) => r.textContent?.includes("bronze_mdm_region_hierarchy"))!;
    expect(regions).toHaveTextContent("Region hierarchy");
    expect(within(regions).getByTestId("layer-chip")).toHaveTextContent("Bronze");
    expect(within(regions).getByTestId("column-count")).toHaveTextContent("8 cols");
    expect(regions).toHaveTextContent("commercial region hierarchy");
    expect(regions).toHaveAttribute("title", `serverless_stable_bico5u_catalog.${S}.bronze_mdm_region_hierarchy`);
    // the weekly update spans gold and the published digest in Lakebase
    const weekly = within(list).getByTestId("domain-weekly-update");
    expect(within(weekly).getAllByTestId("layer-chip").map((c) => c.textContent)).toEqual(["Gold", "Gold", "Lakebase app schema", "Lakebase app schema"]);
  });

  it("filters the list and opens the table drawer from a row", async () => {
    stubFetch({ "/api/data-model": env(fixture) });
    renderWithApp(<DataModel />);
    const list = await screen.findByTestId("table-list", {}, SLOW);
    fireEvent.change(search(list), { target: { value: "escalation_level" } });
    const rows = within(list).getAllByTestId("table-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("watch_item");
    fireEvent.click(rows[0]);
    const drawer = await screen.findByTestId("erd-table-drawer");
    expect(within(drawer).getByRole("table", { name: "Columns of watch_item" })).toHaveTextContent("escalation_level");
    expect(drawer).toHaveTextContent(`databricks_postgres.${S}.watch_item`);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("erd-table-drawer")).not.toBeInTheDocument());
    // a filter also matches labels and comments
    fireEvent.change(search(list), { target: { value: "Treasury" } });
    expect(within(list).getAllByTestId("table-row").map((r) => r.querySelector(".font-mono")?.textContent)).toEqual(["bronze_mdm_fx_rate"]);
    fireEvent.change(search(list), { target: { value: "zzz-nothing" } });
    expect(within(list).getByTestId("empty-state")).toHaveTextContent("No table matches");
  });

  it("a synthetic envelope shows the amber source pill with the reason", async () => {
    stubFetch({ "/api/data-model": env(fixture, "synthetic", "Lakebase unreachable") });
    renderWithApp(<DataModel />);
    await screen.findByTestId("table-list", {}, SLOW);
    const pill = screen.getByTestId("source-pill");
    expect(pill).toHaveAttribute("data-source", "synthetic");
    expect(pill).toHaveTextContent("Synthetic");
    expect(pill).toHaveAttribute("aria-label", expect.stringContaining("Lakebase unreachable"));
  });

  it("a non-enveloped answer that names its own source (live) still gets the pill", async () => {
    stubFetch({ "/api/data-model": { ...fixture, source: "live", as_of: "2026-12-07T07:12:00Z" } });
    renderWithApp(<DataModel />);
    await screen.findByTestId("table-list", {}, SLOW);
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "live");
    expect(screen.getByTestId("er-counts")).toHaveTextContent("35 tables");
  });

  it("a minimal payload (no domains, relationships, architecture) still draws and says what was derived", async () => {
    stubFetch({ "/api/data-model": { tables: [
      { name: "watch_item", layer: "lakebase_app", columns: [{ name: "item_id", type: "TEXT" }, { name: "rule_id", type: "TEXT" }] },
      { name: "alert_rule", layer: "lakebase_app", columns: [{ name: "rule_id", type: "TEXT" }] },
    ] } });
    renderWithApp(<DataModel />);
    await waitFor(() => expect(screen.getByTestId("erd-canvas")).toBeInTheDocument(), SLOW);
    expect(screen.getByTestId("erd-derived")).toHaveTextContent("domains (one per layer)");
    expect(screen.getByTestId("erd-derived")).toHaveTextContent("relationships (by key names)");
    expect(screen.queryByTestId("source-pill")).not.toBeInTheDocument();
    expect(screen.getByTestId("table-list")).toHaveTextContent(`Lakebase app schema · ${S}`);
    expect(screen.getByTestId("er-counts")).toHaveTextContent("2 tables · 1 domains · 1 relationships");
  });

  it("an empty payload shows an empty state and a network failure an error with retry — never a crash", async () => {
    stubFetch({ "/api/data-model": env({}) });
    const { unmount } = renderWithApp(<DataModel />);
    expect(await screen.findByText("No tables in the data model")).toBeInTheDocument();
    unmount();
    stubFetch({ "/api/data-model": { __reject: true } });
    renderWithApp(<DataModel />);
    expect(await screen.findByText("The data model could not load")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("shows a loading skeleton until the data model answers", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    stubFetch({ "/api/data-model": env(fixture) });
    const routed = globalThis.fetch;
    // hold /api/data-model until released (the test setup puts the real fetch back afterwards)
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/data-model")) await gate;
      return routed(input, init);
    }) as typeof fetch;
    renderWithApp(<DataModel />);
    expect(screen.getByRole("status", { name: "Loading the data model…" })).toBeInTheDocument();
    release();
    expect(await screen.findByTestId("table-list", {}, SLOW)).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Loading the data model…" })).not.toBeInTheDocument();
  });
});
