import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ADMIN_ME, DIGEST_CURRENT, DIGEST_LIST, DIGEST_PREV } from "../../test/fixtures";
import { env, renderWithApp, stubFetch } from "../../test/render";
import History, { regionSeries } from "./History";

const routes = (over: Record<string, unknown> = {}) => ({
  "/api/me": env(ADMIN_ME),
  "/api/digests": env([...DIGEST_LIST].reverse()),
  "/api/digests/dg-2026-W49": env(DIGEST_CURRENT),
  "/api/digests/dg-2026-W48": env(DIGEST_PREV),
  ...over,
});

describe("Digest history", () => {
  it("lists digests newest first with trigger, requester, totals and WoW, plus the region chart", async () => {
    stubFetch(routes());
    renderWithApp(<History />, { route: "/history", path: "/history" });
    const table = await screen.findByTestId("digest-table");
    const rows = within(table).getAllByTestId("data-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Week 49 · 30 Nov – 6 Dec 2026");
    expect(rows[0]).toHaveTextContent("scheduled");
    expect(rows[0]).toHaveTextContent("$48.62M");
    expect(rows[0]).toHaveTextContent("+2.8%");
    expect(rows[1]).toHaveTextContent("run now");
    expect(rows[1]).toHaveTextContent("morgan.reyes@example.com");
    expect(rows[1]).toHaveTextContent("−0.6%");
    expect(rows[0]).toHaveTextContent("1 · 1 · 1 · 1");
    expect(screen.getByTestId("region-chart")).toBeInTheDocument();
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "lakebase");
  });

  it("builds the region series oldest → newest", () => {
    const s = regionSeries(DIGEST_LIST);
    expect(s.map((r) => r.iso_week)).toEqual(["2026-W48", "2026-W49"]);
    expect(s[1].APAC).toBe(9_620_000);
    expect(s[0].Americas).toBe(23_700_000);
  });

  it("opening a digest renders the shared digest view and the week-over-week panel", async () => {
    stubFetch(routes());
    renderWithApp(<History />, { route: "/history/dg-2026-W49", path: "/history/:digestId" });
    const view = await screen.findByTestId("digest-view");
    expect(view).toHaveAttribute("data-digest", "dg-2026-W49");
    const wow = screen.getByTestId("wow-panel");
    expect(wow).toHaveTextContent("Week-over-week vs 2026-W48");
    expect(within(wow).getByTestId("wow-entered")).toHaveTextContent("Andes Medical Logistica Ltda");
    expect(within(wow).getByTestId("wow-exited")).toHaveTextContent("Great Plains Ortho Supply");
    expect(within(wow).getByTestId("wow-moved")).toHaveTextContent("#6 → #3");
    expect(within(wow).getByTestId("wow-new-watch")).toHaveTextContent("Bluebonnet Surgical Group");
    expect(within(wow).getByTestId("wow-resolved-watch")).toHaveTextContent("Harbour City Medical Ltd");
    expect(screen.getByTestId("heading-compliance")).toBeInTheDocument();
    expect(screen.getByTestId("back-to-history")).toHaveAttribute("href", "/history");
  });

  it("clicking a list row navigates to the digest", async () => {
    stubFetch(routes());
    renderWithApp(<History />, { route: "/history", path: "/history" });
    const table = await screen.findByTestId("digest-table");
    fireEvent.click(within(table).getAllByTestId("data-row")[1]);
    await waitFor(() => expect(screen.getByTestId("location")).toHaveAttribute("data-path", "/history/dg-2026-W48"));
  });

  it("an unknown digest, an empty history and a failed read never crash", async () => {
    stubFetch(routes({ "/api/digests/dg-x": env(null) }));
    const a = renderWithApp(<History />, { route: "/history/dg-x", path: "/history/:digestId" });
    expect(await screen.findByText("Digest not found")).toBeInTheDocument();
    a.unmount();
    stubFetch(routes({ "/api/digests": env([]) }));
    const b = renderWithApp(<History />, { route: "/history", path: "/history" });
    expect(await screen.findByText("No digests yet")).toBeInTheDocument();
    b.unmount();
    stubFetch(routes({ "/api/digests": { __status: 503, __body: { detail: "store unavailable", code: "store_unavailable" } } }));
    renderWithApp(<History />, { route: "/history", path: "/history" });
    expect(await screen.findByText("The digest history could not load")).toBeInTheDocument();
  });
});
