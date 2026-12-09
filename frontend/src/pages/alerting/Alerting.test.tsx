import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ADMIN_ME, ALERTING, DIVISION_HEAD_ME, OUTBOX, OUTBOX_901, OUTBOX_902, RULE_HISTORY, VIEWER_ME } from "../../test/fixtures";
import { env, renderWithApp, stubFetch } from "../../test/render";
import Alerting from "./Alerting";

const routes = (over: Record<string, unknown> = {}) => ({
  "/api/me": env(ADMIN_ME),
  "/api/alerting": env(ALERTING),
  "/api/alerting/history": env(RULE_HISTORY),
  "/api/outbox": env(OUTBOX),
  "/api/outbox/ob-901": env(OUTBOX_901),
  "/api/outbox/ob-902": env(OUTBOX_902),
  ...over,
});

describe("Alerting & Teams", () => {
  it("shows adapters, rules, settings, escalation matrix, card schema and change history", async () => {
    stubFetch(routes());
    renderWithApp(<Alerting />);
    expect(await screen.findByTestId("adapter-teams")).toHaveAttribute("data-mode", "SIMULATED");
    expect(screen.getByTestId("adapter-teams")).toHaveTextContent("Division Head · Weekly revenue");
    expect(screen.getByTestId("adapter-email")).toHaveTextContent("No SMTP server configured");
    const rules = within(screen.getByTestId("rules-table")).getAllByTestId("data-row");
    expect(rules[0]).toHaveTextContent("Zero or negative sales");
    expect(rules[0]).toHaveTextContent("48 h");
    expect(rules[1]).toHaveTextContent("90 days");
    expect(screen.getAllByTestId("setting-row").map((r) => r.getAttribute("data-key"))).toEqual(["top_n", "contract_horizon_days"]);
    expect(screen.getByTestId("escalation-matrix")).toHaveTextContent("Chief Compliance Officer");
    expect(screen.getByTestId("card-schema")).toHaveTextContent("FactSet");
    expect(await screen.findByTestId("history-table")).toHaveTextContent("Faster follow-up on returns");
  });

  it("editing a rule requires a reason and sends expected_version; a 409 is shown", async () => {
    const { bodies } = stubFetch(routes({
      "PUT /api/alerting/rules/R-ZERO-NEG": { __status: 409, __body: { detail: "Rule R-ZERO-NEG changed (now v4) — reload and retry.", code: "stale" } },
    }));
    renderWithApp(<Alerting />, {});
    fireEvent.click(await screen.findByTestId("edit-rule-R-ZERO-NEG"));
    const dialog = await screen.findByTestId("rule-dialog");
    fireEvent.change(within(dialog).getByTestId("rule-sla"), { target: { value: "24" } });
    fireEvent.click(within(dialog).getByTestId("rule-save"));
    expect(within(dialog).getByText(/A reason of at least 5 characters is required/)).toBeInTheDocument();
    expect(bodies.some((b) => b.method === "PUT")).toBe(false);
    fireEvent.change(within(dialog).getByTestId("rule-reason"), { target: { value: "Returns need a faster owner" } });
    fireEvent.click(within(dialog).getByTestId("rule-save"));
    expect(await within(dialog).findByTestId("rule-error")).toHaveTextContent("changed (now v4)");
    expect(bodies.find((b) => b.method === "PUT")!.body).toEqual({ reason: "Returns need a faster owner", expected_version: 3, ack_sla_hours: 24 });
  });

  it("a saved rule closes the dialog and reloads; settings validate their range", async () => {
    const { calls } = stubFetch(routes({
      "PUT /api/alerting/rules/R-CONTRACT": { rule: { ...ALERTING.rules[1], enabled: false, version: 2 } },
    }));
    renderWithApp(<Alerting />);
    fireEvent.click(await screen.findByTestId("edit-rule-R-CONTRACT"));
    const dialog = await screen.findByTestId("rule-dialog");
    fireEvent.click(within(dialog).getByTestId("rule-enabled"));
    fireEvent.change(within(dialog).getByTestId("rule-reason"), { target: { value: "Paused during renewal season" } });
    fireEvent.click(within(dialog).getByTestId("rule-save"));
    await waitFor(() => expect(screen.queryByTestId("rule-dialog")).toBeNull());
    expect(calls.filter((c) => c === "GET /api/alerting").length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByTestId("edit-setting-contract_horizon_days"));
    const sd = await screen.findByTestId("setting-dialog");
    fireEvent.change(within(sd).getByTestId("setting-value"), { target: { value: "400" } });
    fireEvent.change(within(sd).getByTestId("setting-reason"), { target: { value: "Longer horizon" } });
    fireEvent.click(within(sd).getByTestId("setting-save"));
    expect(within(sd).getByText("Enter a value between 30 and 180.")).toBeInTheDocument();
  });

  it("views without edit_rules see no edit buttons", async () => {
    stubFetch(routes({ "/api/me": env(VIEWER_ME) }));
    renderWithApp(<Alerting />);
    await screen.findByTestId("rules-table");
    expect(screen.queryByTestId("edit-rule-R-ZERO-NEG")).toBeNull();
    expect(screen.queryByTestId("edit-setting-top_n")).toBeNull();
  });

  it("the outbox renders a Teams card in a Teams frame, an email preview, raw JSON, and Resend for admins", async () => {
    const { calls } = stubFetch(routes({ "POST /api/outbox/ob-901/resend": { message: { ...OUTBOX[0], status: "SIMULATED", attempts: 2 } } }));
    renderWithApp(<Alerting />);
    const table = await screen.findByTestId("outbox-table");
    const rows = within(table).getAllByTestId("data-row");
    expect(rows.map((r) => within(r).getAllByTestId("status-chip").at(-1)!.getAttribute("data-tone"))).toEqual(["warning", "warning", "danger"]);
    fireEvent.click(rows[0]);
    const detail = await screen.findByTestId("outbox-detail");
    expect(within(detail).getByTestId("teams-frame")).toBeInTheDocument();
    expect(within(detail).getByTestId("ac-card")).toHaveTextContent("Weekly revenue update · Week 49");
    fireEvent.click(within(detail).getByTestId("raw-toggle"));
    expect(within(detail).getByTestId("raw-json")).toHaveTextContent('"contentType": "application/vnd.microsoft.card.adaptive"');
    fireEvent.click(within(detail).getByTestId("resend"));
    await waitFor(() => expect(calls).toContain("POST /api/outbox/ob-901/resend"));

    fireEvent.click(rows[1]);
    const email = await screen.findByTestId("email-preview");
    expect(within(email).getByTestId("email-to")).toHaveTextContent("division-head@example.com");
    expect(within(email).getByTestId("email-text")).toHaveTextContent("$48.62M");
  });

  it("outbox filters go to the query string; non-admins cannot resend", async () => {
    const { calls } = stubFetch(routes({ "/api/me": env(DIVISION_HEAD_ME) }));
    renderWithApp(<Alerting />);
    fireEvent.change(await screen.findByTestId("outbox-kind"), { target: { value: "ALERT" } });
    fireEvent.change(screen.getByTestId("outbox-channel"), { target: { value: "teams" } });
    await waitFor(() => expect(calls).toContain("GET /api/outbox?kind=ALERT&channel=teams"));
    fireEvent.click(within(await screen.findByTestId("outbox-table")).getAllByTestId("data-row")[0]);
    await screen.findByTestId("outbox-detail");
    expect(screen.queryByTestId("resend")).toBeNull();
  });
});
