import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import fixture from "./__fixtures__/data-model.json";
import { fakeDownloads, fakeRaster } from "./__fixtures__/raster";
import { toErModel } from "./adapter";
import { ErExplorer } from "./ErExplorer";

const model = toErModel(fixture);
const SLOW = { timeout: 8000 };
/** The React Flow canvas mounts per level; under a parallel run a multi-level walk needs more than the 5 s default. */
const CANVAS_TEST_MS = 20_000;
const PREFIX = "stryker-uc12-revenue-updates-data-model";
const S = "stryker_uc12_revenue_updates";

async function canvasAt(level: string) {
  await waitFor(() => expect(screen.getByTestId("erd-canvas")).toHaveAttribute("data-level", level), SLOW);
  return screen.getByTestId("erd-canvas");
}

/** A canvas node; waits because a level change cross-fades the old canvas out before the new nodes mount. */
const node = (id: string) => screen.findByTestId(id, {}, SLOW);

function setup() {
  render(<ErExplorer model={model} filePrefix={PREFIX} sourceSlot={<span data-testid="src">Lakebase</span>} />);
  return userEvent.setup();
}

describe("ErExplorer — zoom levels", { timeout: CANVAS_TEST_MS }, () => {
  it("switches between the four levels with the segmented control", async () => {
    const user = setup();
    let c = await canvasAt("architecture");
    expect(c).toHaveAttribute("data-arch", String(model.architecture.nodes.length));
    expect(await node("erd-arch-netsuite")).toHaveTextContent("Oracle NetSuite");
    expect(await node("erd-arch-d365")).toHaveTextContent("Microsoft Dynamics 365 F&O");
    expect(await node("erd-arch-mdm")).toHaveTextContent("Global MDM");
    expect(await node("erd-arch-lb_app")).toHaveTextContent("Lakebase app schema");
    expect(await node("erd-arch-genie")).toHaveTextContent("Genie space");
    expect(await node("erd-arch-teams")).toHaveTextContent("Teams & email");
    expect(screen.getByTestId("src")).toBeInTheDocument();
    expect(screen.getByTestId("erd-zoom-out")).toBeDisabled();

    await user.click(screen.getByRole("radio", { name: "Domains" }));
    c = await canvasAt("domain");
    expect(c).toHaveAttribute("data-domains", "8");
    expect(await node("erd-domain-weekly-update")).toHaveTextContent("Weekly update");
    expect(await node("erd-domain-chat-roles-audit")).toHaveTextContent("Chat, roles & audit");
    for (const l of ["bronze", "silver", "gold", "lakebase_app"]) expect(await node(`erd-lane-${l}`)).toBeInTheDocument();
    expect(screen.getAllByTestId("erd-logo-lakebase").length).toBeGreaterThan(0);
    expect(await node("erd-ext-mdm")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Entities" }));
    c = await canvasAt("entity");
    expect(c).toHaveAttribute("data-tables", "35");
    const lines = await node(`erd-table-${S}.silver_revenue_line`);
    expect(lines).toHaveTextContent("Revenue lines (USD)");
    expect(lines).not.toHaveTextContent("fx_rate_to_usd");
    expect(await node(`erd-table-${S}.digest`)).toHaveTextContent("Published digests");

    await user.click(screen.getByRole("radio", { name: "Columns" }));
    c = await canvasAt("column");
    expect(within(await node(`erd-table-${S}.silver_revenue_line`)).getByText("fx_rate_to_usd")).toBeInTheDocument();
    expect(screen.getByTestId("erd-edges")).toHaveAttribute("data-count", c.getAttribute("data-edges"));
    expect(screen.getByTestId("erd-legend")).toHaveTextContent("Logical foreign key");
    expect(screen.getByTestId("erd-legend")).toHaveTextContent("Genie");
  });

  it("clicking zooms in (layer → domains → entities → columns) and the breadcrumb / Zoom out go back up", async () => {
    setup();
    await canvasAt("architecture");
    fireEvent.click(await node("erd-arch-uc_gold"));
    await canvasAt("domain");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "gold");
    expect(screen.getByTestId("erd-breadcrumb")).toHaveTextContent("ArchitectureDomainsGold layer");

    fireEvent.click(await node("erd-domain-weekly-update"));
    await canvasAt("entity");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "weekly-update");
    expect(screen.getByTestId("erd-breadcrumb")).toHaveTextContent("Weekly update");
    expect(screen.getByTestId("erd-focus-summary")).toHaveTextContent("immutable weekly digest");

    fireEvent.click(await node(`erd-table-${S}.gold_weekly_update_facts`));
    await canvasAt("column");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", `weekly-update › ${S}.gold_weekly_update_facts`);
    expect(screen.getByTestId("erd-breadcrumb")).toHaveTextContent("Weekly update facts");

    // breadcrumb: back to the domain's entities
    fireEvent.click(within(screen.getByTestId("erd-breadcrumb")).getByRole("button", { name: "Weekly update" }));
    await canvasAt("entity");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "weekly-update");
    // Zoom out: entities → domains (the domain stays highlighted) → architecture
    fireEvent.click(screen.getByTestId("erd-zoom-out"));
    await canvasAt("domain");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "weekly-update");
    fireEvent.click(within(screen.getByTestId("erd-breadcrumb")).getByRole("button", { name: "Domains" }));
    await waitFor(() => expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", ""));
    fireEvent.click(screen.getByTestId("erd-zoom-out"));
    await canvasAt("architecture");
    fireEvent.click(screen.getByTestId("erd-fit"));
    expect(screen.getByTestId("erd-canvas")).toBeInTheDocument();
  });

  it("a table at the Columns level opens the drawer with columns, types, keys, comments and relationships", async () => {
    setup();
    await canvasAt("architecture");
    fireEvent.click(screen.getByRole("radio", { name: "Columns" }));
    await canvasAt("column");
    fireEvent.click(await node(`erd-table-${S}.watch_item`));
    const dialog = await screen.findByTestId("erd-table-drawer");
    const cols = within(dialog).getByRole("table", { name: "Columns of watch_item" });
    expect(cols).toHaveTextContent("escalation_level");
    expect(cols).toHaveTextContent("TIMESTAMPTZ · not null");
    expect(cols).toHaveTextContent(`FK → ${S}.alert_rule.rule_id`);
    expect(cols).toHaveTextContent(`FK → ${S}.digest.digest_id`);
    expect(dialog).toHaveTextContent("item_id (declared)");
    expect(dialog).toHaveTextContent("Lakebase");
    const rels = within(dialog).getByTestId("erd-drawer-relationships");
    expect(rels).toHaveTextContent("raised by rule");
    expect(rels).toHaveTextContent("triage event of item"); // incoming
    // follow a relationship to the other table
    fireEvent.click(within(dialog).getAllByRole("button", { name: "alert_rule.rule_id" })[0]);
    expect(await screen.findByRole("table", { name: "Columns of alert_rule" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("erd-table-drawer")).not.toBeInTheDocument());
  });

  it("an outside system opens its details (what the app reads, write-back, where it lands)", async () => {
    setup();
    await canvasAt("architecture");
    fireEvent.click(await node("erd-arch-netsuite"));
    const dialog = await screen.findByTestId("erd-arch-drawer");
    expect(dialog).toHaveTextContent("ERP of record for the Americas and APAC subsidiaries");
    expect(dialog).toHaveTextContent("outside the boundary");
    expect(dialog).toHaveTextContent("App writes");
    expect(dialog).toHaveTextContent("Write-back");
    expect(dialog).toHaveTextContent(`${S}.bronze_netsuite_transactionline`);
    expect(dialog).toHaveTextContent("extract (native fields)");
    expect(await canvasAt("architecture")).toBeInTheDocument(); // details, not a zoom
  });
});

describe("ErExplorer — export", { timeout: CANVAS_TEST_MS }, () => {
  it("Export SVG and Download PNG save the current level", async () => {
    fakeRaster();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const { saved, revoked } = fakeDownloads();
    const user = setup();
    await canvasAt("architecture");
    await user.click(screen.getByRole("radio", { name: "Entities" }));
    await canvasAt("entity");

    await user.click(screen.getByTestId("erd-export-svg"));
    await waitFor(() => expect(screen.getByTestId("erd-export-status")).toHaveTextContent(`Downloaded ${PREFIX}-entities.svg`), SLOW);
    const svg = await saved[0].blob.text();
    expect(saved[0].name).toBe(`${PREFIX}-entities.svg`);
    for (const t of ["silver_revenue_line", "gold_weekly_update_facts", "bronze_d365_custinvoicetrans", "outbox_message", "access_audit"]) expect(svg).toContain(t);

    await user.click(screen.getByTestId("erd-export-png"));
    await waitFor(() => expect(screen.getByTestId("erd-export-status")).toHaveTextContent(`Downloaded ${PREFIX}-entities.png`), SLOW);
    expect(saved[1].name).toBe(`${PREFIX}-entities.png`);
    expect(saved[1].blob.type).toBe("image/png");
    // both object URLs are released (the exporter revokes them shortly after the download)
    await waitFor(() => expect(revoked).toHaveLength(2), SLOW);
  });

  it("a failing export says so and the explorer keeps working", async () => {
    vi.stubGlobal("Image", class { onerror: (() => void) | null = null; set src(_v: string) { setTimeout(() => this.onerror?.(), 0); } });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const { saved } = fakeDownloads();
    const user = setup();
    await canvasAt("architecture");
    await user.click(screen.getByTestId("erd-export-png"));
    await waitFor(() => expect(screen.getByTestId("erd-export-status")).toHaveTextContent("Export failed: The SVG could not be rasterised"), SLOW);
    expect(saved).toEqual([]);
    expect(screen.getByTestId("erd-export-png")).not.toBeDisabled();
    expect(screen.getByTestId("erd-canvas")).toHaveAttribute("data-level", "architecture");
  });
});
