import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SourcePill } from "./SourcePill";

describe("SourcePill", () => {
  it("labels each tier", () => {
    const { rerender } = render(<SourcePill source="lakebase" as_of="2026-12-07T07:12:00Z" />);
    expect(screen.getByTestId("source-pill")).toHaveTextContent("Lakebase");
    rerender(<SourcePill source="warehouse" />);
    expect(screen.getByTestId("source-pill")).toHaveTextContent("Unity Catalog");
    rerender(<SourcePill source="live" />);
    expect(screen.getByTestId("source-pill")).toHaveTextContent("Databricks API");
  });

  it("synthetic is amber and explains why in the tooltip", () => {
    render(<SourcePill source="synthetic" degraded_reason="Lakebase unreachable: connection refused" />);
    const pill = screen.getByTestId("source-pill");
    expect(pill).toHaveAttribute("data-source", "synthetic");
    expect(pill).toHaveTextContent("Synthetic");
    expect(pill.className).toContain("text-warning");
    fireEvent.focus(pill);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Why degraded: Lakebase unreachable: connection refused");
  });

  it("renders nothing without a known source", () => {
    const { container } = render(<SourcePill source={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
