import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AgentRun } from "../../lib/types";
import {
  ADMIN_ME, AGENT_RUNNING, agentCompleted, APAC_LEAD_ME, CHANNEL_1095, CHANNEL_3012_REDACTED, DIGEST_CURRENT, OUTBOX_901, OUTBOX_902,
  WATCH_101, WATCH_EVENTS,
} from "../../test/fixtures";
import { env, renderWithApp, stubFetch } from "../../test/render";
import WeeklyUpdate from "./WeeklyUpdate";

const POLL = { timeout: 5000 };

const routes = (over: Record<string, unknown> = {}) => ({
  "/api/me": env(ADMIN_ME),
  "/api/digests/current": env(DIGEST_CURRENT),
  "/api/channels/GCH-1095": env(CHANNEL_1095, "warehouse"),
  "/api/channels/GCH-3012": env(CHANNEL_3012_REDACTED, "warehouse"),
  "/api/watch-items/wi-101/events": env(WATCH_EVENTS),
  "/api/outbox/ob-901": env(OUTBOX_901),
  "/api/outbox/ob-902": env(OUTBOX_902),
  ...over,
});

async function openBluebonnet() {
  const table = await screen.findByTestId("zero-negative-table");
  const row = within(table).getAllByTestId("data-row").find((r) => r.textContent?.includes("Bluebonnet Surgical Group"))!;
  fireEvent.click(row);
  return screen.findByTestId("channel-drawer");
}

describe("Weekly Update", () => {
  it("renders the header, KPIs and the four numbered sections from the current digest", async () => {
    stubFetch(routes());
    renderWithApp(<WeeklyUpdate />);
    expect(await screen.findByTestId("week-label")).toHaveTextContent("Week 49 · 30 Nov – 6 Dec 2026");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "lakebase");
    expect(screen.getByTestId("run-link")).toHaveAttribute("href", DIGEST_CURRENT.run_url);
    expect(within(screen.getByTestId("kpi-net")).getByTestId("kpi-value")).toHaveTextContent("$48.62M");
    expect(within(screen.getByTestId("kpi-net")).getByTestId("signed-pct")).toHaveTextContent("+2.8%");
    expect(within(screen.getByTestId("kpi-risk")).getByTestId("kpi-value")).toHaveTextContent("$1.87M");
    expect(within(screen.getByTestId("kpi-zero")).getByTestId("kpi-value")).toHaveTextContent("5");
    expect(screen.getAllByTestId("headline-item")).toHaveLength(4);

    // 1 · top / bottom per region
    expect(screen.getByTestId("heading-top-bottom")).toHaveTextContent("Top 10 and Bottom 10 per region");
    for (const r of ["Americas", "EEMEA", "APAC"]) expect(screen.getByTestId(`region-panel-${r}`)).toBeInTheDocument();
    const amTop = within(screen.getByTestId("top-Americas")).getAllByTestId("ranked-row");
    expect(amTop[0]).toHaveTextContent("Cardinal Ridge Medical Distribution");
    expect(within(amTop[0]).getByTestId("consolidated-badge")).toBeInTheDocument();
    expect(within(amTop[0]).getAllByTestId("source-badge").map((b) => b.getAttribute("data-system"))).toEqual(["NS", "D365"]);
    expect(within(amTop[1]).getByTestId("rank-change")).toHaveAttribute("data-dir", "up");
    expect(within(amTop[2]).getByTestId("rank-change")).toHaveAttribute("data-dir", "down");
    expect(within(amTop[3]).getByTestId("rank-new")).toHaveTextContent("new");
    expect(within(screen.getByTestId("bottom-EEMEA")).getAllByTestId("ranked-row")[0]).toHaveTextContent("Adriatic Ortho d.o.o.");

    // 2 · zero / negative
    expect(screen.getByTestId("heading-zero-negative")).toHaveTextContent("Active channels with zero or negative sales");
    const zero = within(screen.getByTestId("zero-negative-table")).getAllByTestId("data-row");
    expect(zero).toHaveLength(3);
    const blue = zero.find((r) => r.textContent?.includes("Bluebonnet"))!;
    expect(blue).toHaveTextContent("NEGATIVE");
    expect(within(blue).getAllByTestId("money")[0]).toHaveAttribute("data-negative", "true");
    expect(within(blue).getAllByTestId("money")[0]).toHaveTextContent("−$42.8k");

    // 3 · contracts (sorted by days to end; the expired one is red)
    expect(screen.getByTestId("heading-contracts")).toHaveTextContent("Expiring contracts ≤ 90 days");
    const contracts = within(screen.getByTestId("contracts-table")).getAllByTestId("data-row");
    expect(contracts[0]).toHaveTextContent("Gulf Crescent Healthcare Trading LLC");
    expect(within(contracts[0]).getByTestId("days-bar")).toHaveAttribute("data-expired", "true");
    expect(contracts[0]).toHaveTextContent("expired 16 d ago");
    expect(contracts[0]).toHaveTextContent("expired · still selling");
    expect(contracts[1]).toHaveTextContent("no auto-renew");

    // 4 · compliance (CRITICAL first)
    expect(screen.getByTestId("heading-compliance")).toHaveTextContent("Legal & compliance");
    const comp = within(screen.getByTestId("compliance-table")).getAllByTestId("data-row");
    expect(comp[0]).toHaveTextContent("Lumière Chirurgie SAS");
    expect(comp[0]).toHaveTextContent("Anti-bribery review · Sanctions screening");
    expect(comp[0]).toHaveTextContent("restricts sales");

    // DQ footnote
    expect(screen.getByTestId("dq-card")).toHaveTextContent("$84.3k");
    expect(within(screen.getByTestId("dq-exceptions")).getAllByTestId("data-row")).toHaveLength(2);
  });

  it("redacted compliance rows show the restricted text instead of case types", async () => {
    stubFetch(routes());
    renderWithApp(<WeeklyUpdate />);
    const table = await screen.findByTestId("compliance-table");
    const straits = within(table).getAllByTestId("data-row").find((r) => r.textContent?.includes("Straits MedTech"))!;
    expect(within(straits).getByTestId("redacted")).toHaveTextContent("Compliance details restricted to the Compliance function");
    // and in the drawer the case row says it is restricted
    fireEvent.click(straits);
    const drawer = await screen.findByTestId("channel-drawer");
    const cases = await within(drawer).findByTestId("cases-table");
    expect(within(cases).getByTestId("case-redacted")).toHaveTextContent("Restricted to Compliance");
  });

  it("the region filter narrows panels and sections; a regional view shows its note", async () => {
    stubFetch(routes());
    renderWithApp(<WeeklyUpdate />);
    await screen.findByTestId("region-filter");
    fireEvent.click(within(screen.getByTestId("region-filter")).getByRole("button", { name: "APAC" }));
    expect(screen.queryByTestId("region-panel-Americas")).toBeNull();
    expect(screen.getByTestId("region-panel-APAC")).toBeInTheDocument();
    const zero = within(screen.getByTestId("zero-negative-table")).getAllByTestId("data-row");
    expect(zero).toHaveLength(1);
    expect(zero[0]).toHaveTextContent("Pacific Rim Hospital Supplies Ltd");
    expect(within(screen.getByTestId("kpi-net")).getByTestId("kpi-value")).toHaveTextContent("$9.62M");
  });

  it("a Regional Lead view only lists its region and shows the view note", async () => {
    stubFetch(routes({
      "/api/me": env(APAC_LEAD_ME),
      "/api/digests/current": env({ ...DIGEST_CURRENT, view_note: "Filtered to APAC for the Regional Lead view; compliance details restricted" }),
    }));
    renderWithApp(<WeeklyUpdate />);
    expect(await screen.findByTestId("view-note")).toHaveTextContent("Filtered to APAC");
    await waitFor(() => expect(screen.queryByTestId("region-panel-Americas")).toBeNull());
    expect(within(screen.getByTestId("region-filter")).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "APAC"]);
  });

  it("clicking a row opens the channel drawer with lines, crosswalk, contracts, watch items and history", async () => {
    const { calls } = stubFetch(routes());
    renderWithApp(<WeeklyUpdate />);
    const drawer = await openBluebonnet();
    expect(within(drawer).getByRole("heading", { name: "Bluebonnet Surgical Group" })).toBeInTheDocument();
    expect(await within(drawer).findByTestId("channel-header")).toHaveTextContent("Most recent verified legal name");
    expect(calls).toContain("GET /api/channels/GCH-1095");
    const lines = within(drawer).getByTestId("lines-table");
    expect(lines).toHaveTextContent("CM-2026-00431");
    expect(lines).toHaveTextContent("credit memo");
    expect(lines).toHaveTextContent("USD −54,400.00");
    expect(within(drawer).getByTestId("xref-table")).toHaveTextContent("EXACT_TAX_ID");
    expect(within(drawer).getByTestId("contracts-detail-table")).toHaveTextContent("CT-81002");
    expect(within(drawer).getByTestId("weekly-chart")).toBeInTheDocument();
    const item = within(drawer).getByTestId("watch-item");
    expect(item).toHaveAttribute("data-status", "NEW");
    expect(await within(item).findByTestId("watch-event")).toHaveTextContent("created");
    expect(within(drawer).getByTestId("source-pill")).toHaveAttribute("data-source", "warehouse");
  });

  it("triage needs a reason, sends expected_status and surfaces a 409", async () => {
    const { bodies } = stubFetch(routes({
      "POST /api/watch-items/wi-101/action": { __status: 409, __body: { detail: "The item changed since you loaded it (now ACKNOWLEDGED). Reload and retry.", code: "stale" } },
    }));
    renderWithApp(<WeeklyUpdate />);
    const drawer = await openBluebonnet();
    const item = await within(drawer).findByTestId("watch-item");
    fireEvent.click(within(item).getByTestId("action-ESCALATE"));
    const submit = within(item).getByTestId("action-submit");
    expect(submit).toBeDisabled();
    fireEvent.change(within(item).getByTestId("reason-input"), { target: { value: "ok" } });
    expect(submit).toBeDisabled();
    fireEvent.change(within(item).getByTestId("reason-input"), { target: { value: "Recall returns need the Division Head" } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(await within(item).findByTestId("action-error")).toHaveTextContent("The item changed since you loaded it");
    const sent = bodies.find((b) => b.method === "POST" && b.url === "/api/watch-items/wi-101/action")!;
    expect(sent.body).toEqual({ action: "ESCALATE", expected_status: "NEW", reason: "Recall returns need the Division Head" });
  });

  it("a successful action updates the item and reloads its history", async () => {
    stubFetch(routes({
      "POST /api/watch-items/wi-101/action": { item: { ...WATCH_101, status: "ACKNOWLEDGED", acknowledged_by: ADMIN_ME.email }, event: WATCH_EVENTS[0] },
    }));
    renderWithApp(<WeeklyUpdate />);
    const drawer = await openBluebonnet();
    const item = await within(drawer).findByTestId("watch-item");
    fireEvent.click(within(item).getByTestId("action-ACKNOWLEDGE"));
    fireEvent.click(within(item).getByTestId("action-submit"));
    await waitFor(() => expect(within(drawer).getByTestId("watch-item")).toHaveAttribute("data-status", "ACKNOWLEDGED"));
    expect(within(drawer).queryByTestId("action-ACKNOWLEDGE")).toBeNull();
    expect(await screen.findByTestId("toast")).toHaveTextContent("Acknowledge");
  });

  it("items the view may not act on show no triage buttons", async () => {
    stubFetch(routes({ "/api/channels/GCH-1095": env({ ...CHANNEL_1095, watch_items: [{ ...WATCH_101, can_act: false }] }, "warehouse") }));
    renderWithApp(<WeeklyUpdate />);
    const drawer = await openBluebonnet();
    expect(await within(drawer).findByTestId("read-only-note")).toBeInTheDocument();
    expect(within(drawer).queryByTestId("action-ACKNOWLEDGE")).toBeNull();
  });

  it("Explain with AI polls the run, shows steps, drivers and follow-ups, and confirms the proposal", async () => {
    let polls = 0;
    const done = agentCompleted(new Date(Date.now() + 10 * 60_000).toISOString());
    const { bodies } = stubFetch(routes({
      "POST /api/agent/explain": { run: AGENT_RUNNING },
      "/api/agent/runs/ar-77": () => { polls += 1; return env<AgentRun>(polls > 1 ? done : AGENT_RUNNING); },
      "POST /api/agent/runs/ar-77/confirm": { item: { ...WATCH_101, status: "ESCALATED", escalation_level: 2 }, replayed: false },
    }));
    renderWithApp(<WeeklyUpdate />);
    const drawer = await openBluebonnet();
    fireEvent.click(await within(drawer).findByTestId("explain-button"));
    expect(await within(drawer).findByText("Checking governed revenue lines")).toBeInTheDocument();
    expect(bodies.find((b) => b.url === "/api/agent/explain")!.body).toEqual({ digest_id: "dg-2026-W49", item_key: "ZERO_NEGATIVE:Americas:GCH-1095" });

    expect(await within(drawer).findByTestId("agent-summary", {}, POLL)).toHaveTextContent("recall return credit memo");
    expect(within(drawer).getAllByTestId("agent-step")).toHaveLength(3);
    expect(within(drawer).getByTestId("evidence-chip")).toHaveTextContent("NS-CM-2026-00431-1");
    expect(within(drawer).getByTestId("follow-up")).toHaveTextContent("Which other channels received credit memos");
    const card = within(drawer).getByTestId("proposal-card");
    expect(card).toHaveTextContent("The agent proposes: ESCALATE");
    expect(card).toHaveTextContent("Nothing is written until you confirm");
    expect(within(card).getByTestId("proposal-countdown")).toHaveTextContent(/expires in (9|10):\d\d/);

    fireEvent.click(within(card).getByTestId("confirm-proposal"));
    expect(await within(card).findByTestId("proposal-confirmed")).toHaveTextContent("escalated");
    const confirm = bodies.find((b) => b.url === "/api/agent/runs/ar-77/confirm")!;
    expect((confirm.body as Record<string, string>).confirmation_token).toBe("tok-abc");
    expect((confirm.body as Record<string, string>).idempotency_key).toMatch(/[0-9a-f-]{20,}/);
    await waitFor(() => expect(within(drawer).getByTestId("watch-item")).toHaveAttribute("data-status", "ESCALATED"));
  }, 15_000);

  it("an expired proposal cannot be confirmed; a follow-up chip opens the chat with the question", async () => {
    stubFetch(routes({
      "POST /api/agent/explain": { run: agentCompleted(new Date(Date.now() - 1000).toISOString()) },
    }));
    renderWithApp(<WeeklyUpdate />);
    const drawer = await openBluebonnet();
    fireEvent.click(await within(drawer).findByTestId("explain-button"));
    expect(await within(drawer).findByTestId("proposal-expired")).toHaveTextContent("Proposal expired — explain again");
    expect(within(drawer).queryByTestId("confirm-proposal")).toBeNull();
    fireEvent.click(within(drawer).getByTestId("follow-up"));
    await waitFor(() => expect(screen.getByTestId("location").getAttribute("data-path")).toMatch(/^\/chat\?q=Which%20other%20channels/));
  });

  it("View Teams card loads the first Teams WEEKLY_DIGEST message and renders the Adaptive Card", async () => {
    const { calls } = stubFetch(routes({ "/api/digests/current": env({ ...DIGEST_CURRENT, outbox_message_ids: ["ob-902", "ob-901"] }) }));
    renderWithApp(<WeeklyUpdate />);
    fireEvent.click(await screen.findByTestId("view-teams-card"));
    const modal = await screen.findByTestId("teams-card-modal");
    expect(await within(modal).findByTestId("ac-card")).toHaveTextContent("Weekly revenue update · Week 49");
    expect(within(modal).getByTestId("teams-channel")).toHaveTextContent("Division Head · Weekly revenue");
    expect(modal).toHaveTextContent("SIMULATED");
    expect(calls.indexOf("GET /api/outbox/ob-902")).toBeLessThan(calls.indexOf("GET /api/outbox/ob-901"));
  });

  it("no published digest → an empty state that points to Pipelines", async () => {
    stubFetch(routes({ "/api/digests/current": env(null) }));
    renderWithApp(<WeeklyUpdate />);
    expect(await screen.findByText("No weekly update has been published yet")).toBeInTheDocument();
    expect(screen.getByTestId("run-job-link")).toHaveAttribute("href", "/pipelines");
  });

  it("a failed read shows an error with retry, and a synthetic envelope the amber pill", async () => {
    stubFetch(routes({ "/api/digests/current": { __reject: true } }));
    const { unmount } = renderWithApp(<WeeklyUpdate />);
    expect(await screen.findByText("The weekly update could not load")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    unmount();
    stubFetch(routes({ "/api/digests/current": env(DIGEST_CURRENT, "synthetic", "Lakebase unreachable") }));
    renderWithApp(<WeeklyUpdate />);
    expect(await screen.findByTestId("week-label")).toBeInTheDocument();
    expect(screen.getAllByTestId("source-pill")[0]).toHaveAttribute("data-source", "synthetic");
  });
});
