import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ADMIN_ME, AUDIT, DIVISION_HEAD_ME, GRANTS, HEALTH } from "../../test/fixtures";
import { env, renderWithApp, stubFetch } from "../../test/render";
import Admin from "./Admin";

const routes = (over: Record<string, unknown> = {}) => ({
  "/api/me": env(ADMIN_ME),
  "/api/admin/grants": env(GRANTS),
  "/api/admin/audit": env(AUDIT),
  "/api/health": HEALTH,
  ...over,
});

describe("Admin", () => {
  it("lists grants with the bootstrap badge, the audit and health", async () => {
    stubFetch(routes());
    renderWithApp(<Admin />);
    const rows = within(await screen.findByTestId("grants-table")).getAllByTestId("data-row");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByTestId("bootstrap-badge")).toBeInTheDocument();
    expect(rows[2]).toHaveTextContent("Regional Lead – APAC");
    expect(await screen.findByTestId("audit-table")).toHaveTextContent("APAC lead onboarding");
    expect(await screen.findByTestId("health-card")).toHaveTextContent("stryker_uc12_revenue_updates");
    expect(screen.getByTestId("health-card")).toHaveTextContent("databricks-claude-sonnet-5");
  });

  it("revoking the last admin shows the 409 message", async () => {
    const { bodies } = stubFetch(routes({
      "POST /api/admin/grants/revoke": { __status: 409, __body: { detail: "dana.whitfield@example.com is the last admin; grant ADMIN to someone else first.", code: "last_admin" } },
    }));
    renderWithApp(<Admin />);
    fireEvent.click(await screen.findByTestId("revoke-dana.whitfield@example.com-ADMIN"));
    const dialog = await screen.findByTestId("revoke-dialog");
    expect(within(dialog).getByTestId("revoke-confirm")).toBeDisabled();
    fireEvent.change(within(dialog).getByTestId("revoke-reason"), { target: { value: "Leaving the program" } });
    fireEvent.click(within(dialog).getByTestId("revoke-confirm"));
    expect(await within(dialog).findByTestId("revoke-error")).toHaveTextContent("is the last admin");
    expect(bodies.find((b) => b.url === "/api/admin/grants/revoke")!.body).toEqual({ email: "dana.whitfield@example.com", role: "ADMIN", reason: "Leaving the program" });
  });

  it("grants a regional role with its region and reason, then refreshes", async () => {
    const { bodies, calls } = stubFetch(routes({ "POST /api/admin/grants": { grant: { email: "lea.martin@example.com", role: "REGIONAL_LEAD", region: "EEMEA" } } }));
    renderWithApp(<Admin />);
    const form = await screen.findByTestId("grant-form");
    fireEvent.change(within(form).getByTestId("grant-email"), { target: { value: "lea.martin@example.com" } });
    fireEvent.change(within(form).getByTestId("grant-role"), { target: { value: "REGIONAL_LEAD" } });
    fireEvent.change(within(form).getByTestId("grant-region"), { target: { value: "EEMEA" } });
    expect(within(form).getByTestId("grant-submit")).toBeDisabled();
    fireEvent.change(within(form).getByTestId("grant-reason"), { target: { value: "EEMEA lead onboarding" } });
    fireEvent.click(within(form).getByTestId("grant-submit"));
    await waitFor(() => expect(bodies.find((b) => b.url === "/api/admin/grants" && b.method === "POST")?.body)
      .toEqual({ email: "lea.martin@example.com", role: "REGIONAL_LEAD", region: "EEMEA", reason: "EEMEA lead onboarding" }));
    await waitFor(() => expect(calls.filter((c) => c === "GET /api/admin/grants").length).toBeGreaterThanOrEqual(2));
  });

  it("reset triage needs a reason and reports the count", async () => {
    stubFetch(routes({ "POST /api/admin/reset-triage": { reset: 9 } }));
    renderWithApp(<Admin />);
    fireEvent.click(await screen.findByTestId("reset-open"));
    const dialog = await screen.findByTestId("reset-dialog");
    expect(within(dialog).getByTestId("reset-confirm")).toBeDisabled();
    fireEvent.change(within(dialog).getByTestId("reset-reason"), { target: { value: "Demo rehearsal" } });
    fireEvent.click(within(dialog).getByTestId("reset-confirm"));
    expect(await screen.findByTestId("reset-done")).toHaveTextContent("9 watch items reset to NEW");
  });

  it("non-admins see an admins-only state and no admin reads", async () => {
    const { calls } = stubFetch(routes({ "/api/me": env(DIVISION_HEAD_ME) }));
    renderWithApp(<Admin />);
    expect(await screen.findByText("Admins only")).toBeInTheDocument();
    expect(calls.some((c) => c.includes("/api/admin/"))).toBe(false);
  });
});
