import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AdaptiveCard } from "../lib/types";
import { SAMPLE_CARD } from "../test/fixtures";
import { AdaptiveCardView, extractCard, TeamsFrame } from "./AdaptiveCardView";

describe("AdaptiveCardView", () => {
  it("renders TextBlock size / weight / color / subtle and inline bold", () => {
    render(<AdaptiveCardView card={SAMPLE_CARD} />);
    const blocks = screen.getAllByTestId("ac-textblock");
    const title = blocks.find((b) => b.textContent === "Weekly revenue update · Week 49")!;
    expect(title).toHaveAttribute("data-size", "Large");
    expect(title).toHaveAttribute("data-weight", "Bolder");
    expect(title.style.fontSize).toBe("20px");
    expect(title.style.fontWeight).toBe("700");
    const subtle = blocks.find((b) => b.textContent?.includes("Rolling 13-week"))!;
    expect(within(subtle).getByText("$48.62M").tagName).toBe("STRONG");
    expect(blocks.find((b) => b.textContent === "+8.1% WoW")).toHaveAttribute("data-color", "Good");
  });

  it("renders FactSet rows, ColumnSet widths and Container styles", () => {
    render(<AdaptiveCardView card={SAMPLE_CARD} />);
    const facts = screen.getByTestId("ac-factset");
    expect(within(facts).getByText("Selling channels")).toBeInTheDocument();
    expect(within(facts).getByText("88 of 96")).toBeInTheDocument();
    expect(within(facts).getByText("$1.87M")).toBeInTheDocument();
    const cols = within(screen.getByTestId("ac-columnset")).getAllByTestId("ac-column");
    expect(cols.map((c) => c.getAttribute("data-width"))).toEqual(["auto", "stretch", "80px"]);
    expect(cols[0].style.flex).toBe("0 0 auto");
    expect(cols[1].style.flex).toBe("1 1 0%");
    expect(cols[2].style.width).toBe("80px");
    const box = screen.getByTestId("ac-container");
    expect(box).toHaveAttribute("data-style", "attention");
    expect(box.style.background).not.toBe("");
    expect(box).toHaveTextContent("Gulf Crescent still invoicing after contract expiry");
  });

  it("renders Action.OpenUrl (ActionSet and card-level) as new-tab links", () => {
    render(<AdaptiveCardView card={SAMPLE_CARD} />);
    const actions = screen.getAllByTestId("ac-action");
    expect(actions.map((a) => a.textContent)).toEqual(["Open the weekly update", "Ask a follow-up"]);
    for (const a of actions) {
      expect(a).toHaveAttribute("target", "_blank");
      expect(a).toHaveAttribute("rel", "noreferrer");
    }
    expect(actions[0]).toHaveAttribute("href", "https://example.databricksapps.com/weekly");
  });

  it("shows unknown element types as a small JSON stub instead of failing", () => {
    const card = { type: "AdaptiveCard", version: "1.5", body: [
      { type: "TextBlock", text: "Known" },
      { type: "Image", url: "https://example.com/chart.png", altText: "chart" },
    ] } as unknown as AdaptiveCard;
    render(<AdaptiveCardView card={card} />);
    const stub = screen.getByTestId("ac-unknown");
    expect(stub).toHaveAttribute("data-type", "Image");
    expect(stub).toHaveTextContent('"type":"Image"');
    expect(screen.getByText("Known")).toBeInTheDocument();
  });

  it("unwraps a Teams webhook body and frames it like a Teams channel post", () => {
    const body = { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: SAMPLE_CARD }] };
    expect(extractCard(body)?.version).toBe("1.5");
    expect(extractCard({ nope: true })).toBeNull();
    render(<TeamsFrame target="Division Head · Weekly revenue" at="2026-12-07T07:12:30Z"><AdaptiveCardView card={body} /></TeamsFrame>);
    expect(screen.getByTestId("teams-channel")).toHaveTextContent("Division Head · Weekly revenue");
    expect(screen.getByText("Revenue Updates bot")).toBeInTheDocument();
    expect(screen.getByTestId("ac-card")).toHaveAttribute("data-version", "1.5");
  });

  it("a payload without a card renders the stub, not a crash", () => {
    render(<AdaptiveCardView card={{ to: "x@example.com" }} />);
    expect(screen.getByTestId("ac-card")).toHaveAttribute("data-empty", "true");
    expect(screen.getByTestId("ac-unknown")).toBeInTheDocument();
  });
});
