import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ADMIN_ME, MAPPING } from "../../test/fixtures";
import { env, renderWithApp, stubFetch } from "../../test/render";
import Mapping, { filterRows } from "./Mapping";

const routes = (over: Record<string, unknown> = {}) => ({ "/api/me": env(ADMIN_ME), "/api/mapping": env(MAPPING, "warehouse"), ...over });

describe("Mapping docs", () => {
  it("shows the system cards, the mapping table and the validation badge", async () => {
    stubFetch(routes());
    renderWithApp(<Mapping />);
    const cards = await screen.findAllByTestId("system-card");
    expect(cards.map((c) => c.querySelector("div")?.textContent)).toEqual(["Oracle NetSuite", "Microsoft Dynamics 365 F&O", "Global MDM"]);
    expect(cards[1]).toHaveTextContent("CustInvoiceTrans");
    const rows = within(screen.getByTestId("mapping-table")).getAllByTestId("data-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("transactionLine.netamount");
    expect(rows[0]).toHaveTextContent("bronze_ns_transaction_line.netamount");
    expect(rows[0]).toHaveTextContent("silver_revenue_line.amount_local");
    expect(rows[0]).toHaveTextContent("Sign flipped");
    expect(screen.getByTestId("validation-badge")).toHaveAttribute("data-state", "ok");
    expect(screen.getByTestId("validation-badge")).toHaveTextContent("3 targets validated against Unity Catalog");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "warehouse");
  });

  it("filters by system, target layer and search", async () => {
    stubFetch(routes());
    renderWithApp(<Mapping />);
    await screen.findByTestId("mapping-table");
    fireEvent.change(screen.getByTestId("filter-system"), { target: { value: "Microsoft Dynamics 365 F&O" } });
    let rows = within(screen.getByTestId("mapping-table")).getAllByTestId("data-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("M-D365-004");
    fireEvent.change(screen.getByTestId("filter-system"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("filter-layer"), { target: { value: "gold" } });
    rows = within(screen.getByTestId("mapping-table")).getAllByTestId("data-row");
    expect(rows.map((r) => r.querySelector("td")?.textContent)).toEqual(["M-MDM-002"]);
    fireEvent.change(screen.getByTestId("filter-layer"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("mapping-search"), { target: { value: "sign" } });
    expect(within(screen.getByTestId("mapping-table")).getAllByTestId("data-row")).toHaveLength(1);
    fireEvent.change(screen.getByTestId("mapping-search"), { target: { value: "zzz" } });
    expect(screen.getByText("No mapping row matches")).toBeInTheDocument();
    expect(filterRows(MAPPING.rows, "Global MDM", "", "")).toHaveLength(1);
  });

  it("exports are plain download links", async () => {
    stubFetch(routes());
    renderWithApp(<Mapping />);
    await screen.findByTestId("mapping-table");
    expect(screen.getByTestId("export-csv")).toHaveAttribute("href", "/api/mapping/export.csv");
    expect(screen.getByTestId("export-csv")).toHaveAttribute("download");
    expect(screen.getByTestId("export-md")).toHaveAttribute("href", "/api/mapping/export.md");
    expect(screen.getByTestId("export-md")).toHaveTextContent("Export Markdown");
  });

  it("missing UC targets turn the badge amber; a null validation says why", async () => {
    stubFetch(routes({ "/api/mapping": env({ ...MAPPING, validated: { checked: 3, missing: ["gold_channel_scorecard.risk_score"] } }) }));
    const a = renderWithApp(<Mapping />);
    expect(await screen.findByTestId("validation-badge")).toHaveAttribute("data-state", "missing");
    expect(screen.getByTestId("validation-badge")).toHaveTextContent("gold_channel_scorecard.risk_score");
    a.unmount();
    stubFetch(routes({ "/api/mapping": env({ ...MAPPING, validated: null }, "synthetic", "warehouse unavailable") }));
    renderWithApp(<Mapping />);
    expect(await screen.findByTestId("validation-badge")).toHaveAttribute("data-state", "unknown");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "synthetic");
  });
});
