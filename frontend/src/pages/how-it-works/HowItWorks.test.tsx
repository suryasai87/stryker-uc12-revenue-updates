import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ADMIN_ME, RESOURCES } from "../../test/fixtures";
import { env, renderWithApp, stubFetch } from "../../test/render";
import HowItWorks from "./HowItWorks";

const routes = (over: Record<string, unknown> = {}) => ({ "/api/me": env(ADMIN_ME), "/api/platform/resources": env(RESOURCES, "live"), ...over });

describe("How It Works", () => {
  it("renders the four-lane animated flow with 13 numbered steps and the legend", async () => {
    stubFetch(routes());
    renderWithApp(<HowItWorks />);
    expect(screen.getByTestId("flow-diagram")).toBeInTheDocument();
    expect(screen.getAllByTestId("flow-node")).toHaveLength(13);
    expect(screen.getAllByTestId("flow-band").map((b) => b.getAttribute("data-band"))).toEqual(["A", "B", "C", "D"]);
    expect(screen.getAllByTestId("flow-step").map((s) => Number(s.textContent)).sort((a, b) => a - b)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
    for (const t of ["Oracle NetSuite", "Microsoft Dynamics 365 F&O", "Global MDM", "Weekly job", "Teams adapter", "Division Head", "Genie space", "Agent"]) {
      expect(screen.getByText(t)).toBeInTheDocument();
    }
    expect(screen.getByText("SIMULATED when no webhook")).toBeInTheDocument();
    expect(screen.getAllByTestId("flow-step-card")).toHaveLength(4);
    expect(screen.getAllByTestId("flow-edge").length).toBeGreaterThan(10);
  });

  it("spotlights a step group from the legend", () => {
    stubFetch(routes());
    renderWithApp(<HowItWorks />);
    const cards = screen.getAllByTestId("flow-step-card");
    fireEvent.mouseEnter(cards[2]);
    expect(document.querySelector('[data-node="job"]')!.getAttribute("data-lit")).toBe("true");
    expect(document.querySelector('[data-node="bronze"]')!.getAttribute("data-lit")).toBe("false");
    fireEvent.mouseLeave(cards[2]);
    expect(document.querySelector('[data-node="job"]')!.getAttribute("data-lit")).toBeNull();
  });

  it("answers the four questions", () => {
    stubFetch(routes());
    renderWithApp(<HowItWorks />);
    const qs = within(screen.getByTestId("four-questions")).getAllByTestId("question");
    expect(qs.map((q) => q.textContent)).toEqual([
      expect.stringContaining("Top 10 and bottom 10 per region"),
      expect.stringContaining("Active channels with zero or negative sales"),
      expect.stringContaining("Contracts expiring within 90 days"),
      expect.stringContaining("Legal and compliance issues"),
    ]);
  });

  it("Where it runs: links open in a new tab, plain values render as mono text", async () => {
    stubFetch(routes());
    renderWithApp(<HowItWorks />);
    const panel = await screen.findByTestId("where-it-runs");
    expect(panel).toHaveTextContent("opening a link uses your own workspace permissions");
    const links = within(panel).getAllByTestId("resource-link");
    expect(links).toHaveLength(2);
    for (const a of links) {
      expect(a).toHaveAttribute("target", "_blank");
      expect(a).toHaveAttribute("rel", "noreferrer");
    }
    expect(within(panel).getByTestId("resource-value")).toHaveTextContent("stryker_uc12_revenue_updates");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "live");
  });

  it("Where it runs renders nothing when empty or failing, and the page still renders", async () => {
    const { calls } = stubFetch(routes({ "/api/platform/resources": env({ groups: [] }) }));
    const a = renderWithApp(<HowItWorks />);
    await waitFor(() => expect(calls).toContain("GET /api/platform/resources"));
    expect(screen.queryByTestId("where-it-runs")).toBeNull();
    a.unmount();
    stubFetch(routes({ "/api/platform/resources": { __status: 500 } }));
    renderWithApp(<HowItWorks />);
    await waitFor(() => expect(screen.getByTestId("flow-diagram")).toBeInTheDocument());
    expect(screen.queryByTestId("where-it-runs")).toBeNull();
    expect(screen.getByTestId("four-questions")).toBeInTheDocument();
  });
});
