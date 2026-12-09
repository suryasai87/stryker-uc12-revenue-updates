import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { apiGet, VIEW_AS_KEY } from "../lib/api";
import { ADMIN_ME, APAC_LEAD_ME, VIEWER_ME } from "../test/fixtures";
import { env, renderWithApp, stubFetch } from "../test/render";
import { Layout } from "./Layout";
import { VIEW_AS_OPTIONS } from "./Navbar";

/** A page that reads on mount — proves a view-as switch re-mounts pages so their reads re-run. */
function Probe() {
  useEffect(() => {
    void apiGet("/digests/current").catch(() => undefined);
  }, []);
  return <div data-testid="page-probe">probe</div>;
}

const shell = (
  <Routes>
    <Route path="/" element={<Layout />}>
      <Route index element={<Probe />} />
      <Route path="*" element={<Probe />} />
    </Route>
  </Routes>
);

describe("App shell", () => {
  it("navbar shows title, subtitle, email and effective role; the sidebar lists the pages in order", async () => {
    stubFetch({ "/api/me": env(ADMIN_ME), "/api/digests/current": env(null) });
    renderWithApp(shell);
    const nav = screen.getByTestId("navbar");
    expect(nav).toHaveTextContent("Revenue Updates");
    expect(nav).toHaveTextContent("Division Head · weekly channel intelligence");
    expect(await within(nav).findByTestId("user-email")).toHaveTextContent("dana.whitfield@example.com");
    expect(within(nav).getByTestId("role-chip")).toHaveTextContent("Admin");
    const links = within(screen.getByTestId("sidebar")).getAllByRole("link").map((a) => a.textContent);
    expect(links).toEqual(["How It Works", "Weekly Update", "Digest history", "Chat", "Mapping docs", "Pipelines", "Alerting & Teams", "Data model", "Admin"]);
    expect(screen.getByTestId("nav-how-it-works")).toHaveAttribute("aria-current", "page");
  });

  it("non-admins get no view-as switcher and no Admin link", async () => {
    stubFetch({ "/api/me": env(VIEWER_ME), "/api/digests/current": env(null) });
    renderWithApp(shell);
    expect(await screen.findByTestId("role-chip")).toHaveTextContent("Viewer");
    expect(screen.queryByTestId("view-as")).toBeNull();
    expect(screen.queryByTestId("nav-admin")).toBeNull();
  });

  it("view-as: admins pick a persona, it is stored, sent as X-View-As, /api/me and the page re-fetch", async () => {
    const { bodies } = stubFetch({
      "/api/me": (_u: string, init?: RequestInit) => env((init?.headers as Record<string, string>)?.["X-View-As"] === "REGIONAL_LEAD:APAC" ? APAC_LEAD_ME : ADMIN_ME),
      "/api/digests/current": env(null),
    });
    renderWithApp(shell);
    const select = await screen.findByTestId("view-as");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(VIEW_AS_OPTIONS.map((o) => o.label));
    expect(VIEW_AS_OPTIONS.map((o) => o.label)).toEqual(["Me (real roles)", "Division Head", "Regional Lead – Americas", "Regional Lead – EEMEA", "Regional Lead – APAC", "Compliance", "RevOps analyst", "Viewer"]);
    const pageReads = () => bodies.filter((b) => b.url === "/api/digests/current").length;
    await waitFor(() => expect(pageReads()).toBeGreaterThanOrEqual(1));
    const before = pageReads();

    fireEvent.change(select, { target: { value: "REGIONAL_LEAD:APAC" } });
    expect(localStorage.getItem(VIEW_AS_KEY)).toBe("REGIONAL_LEAD:APAC");
    await waitFor(() => expect(screen.getByTestId("role-chip")).toHaveTextContent("Regional Lead – APAC"));
    const me = bodies.filter((b) => b.url === "/api/me").at(-1)!;
    expect(me.headers["X-View-As"]).toBe("REGIONAL_LEAD:APAC");
    await waitFor(() => expect(pageReads()).toBeGreaterThan(before));
    expect(bodies.filter((b) => b.url === "/api/digests/current").at(-1)!.headers["X-View-As"]).toBe("REGIONAL_LEAD:APAC");
    // the APAC lead view has no admin permission → no Admin link while viewing as
    expect(screen.queryByTestId("nav-admin")).toBeNull();

    fireEvent.change(screen.getByTestId("view-as"), { target: { value: "" } });
    expect(localStorage.getItem(VIEW_AS_KEY)).toBeNull();
    await waitFor(() => expect(screen.getByTestId("role-chip")).toHaveTextContent("Admin"));
  });

  it("a stored view-as is dropped for a user who is not an admin", async () => {
    localStorage.setItem(VIEW_AS_KEY, "DIVISION_HEAD");
    stubFetch({ "/api/me": env(VIEWER_ME), "/api/digests/current": env(null) });
    renderWithApp(shell);
    await screen.findByTestId("role-chip");
    await waitFor(() => expect(localStorage.getItem(VIEW_AS_KEY)).toBeNull());
  });

  it("theme toggle and sidebar collapse persist", async () => {
    stubFetch({ "/api/me": env(ADMIN_ME), "/api/digests/current": env(null) });
    renderWithApp(shell);
    fireEvent.click(screen.getByTestId("theme-toggle"));
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(localStorage.getItem("uc12.theme")).toBe("light");
    fireEvent.click(screen.getByTestId("sidebar-collapse"));
    expect(screen.getByTestId("sidebar")).toHaveAttribute("data-collapsed", "true");
    expect(localStorage.getItem("uc12.sidebarCollapsed")).toBe("true");
    fireEvent.click(screen.getByTestId("theme-toggle"));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });
});
