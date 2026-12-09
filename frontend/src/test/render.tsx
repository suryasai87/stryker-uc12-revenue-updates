import { render, RenderOptions } from "@testing-library/react";
import { ReactElement, ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { vi } from "vitest";
import { AppStateProvider } from "../context/AppState";
import { ToastProvider } from "../context/Toast";
import type { Source } from "../lib/types";

export type Fixture = unknown | { __status: number; __body?: unknown } | { __reject: true } | ((url: string, init?: RequestInit) => unknown);

/**
 * Route fetch by "METHOD /path" or "/path" prefix ("/api/digests" matches "/api/digests?x=1"); the longest key wins and
 * method-specific keys beat plain ones. A value of {__status, __body} answers that status; {__reject: true} simulates a
 * network failure; a function is called with (url, init) and its return value is the fixture; unmatched URLs answer
 * 404 {detail}. Installs the router as globalThis.fetch and returns a spy on it plus the "METHOD url" call log.
 */
export function stubFetch(routes: Record<string, Fixture>) {
  const calls: string[] = [];
  const bodies: { method: string; url: string; body: unknown; headers: Record<string, string> }[] = [];
  const keys = Object.keys(routes).sort((a, b) => b.length - a.length);
  const router = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}));
    let parsed: unknown = null;
    if (typeof init?.body === "string") { try { parsed = JSON.parse(init.body); } catch { parsed = init.body; } }
    bodies.push({ method, url, body: parsed, headers });
    const key = keys.find((k) => k.startsWith(`${method} `) && url.startsWith(k.slice(method.length + 1)))
      ?? keys.find((k) => !/^[A-Z]+ /.test(k) && url.startsWith(k));
    let hit: unknown = key ? routes[key] : undefined;
    if (typeof hit === "function") hit = (hit as (u: string, i?: RequestInit) => unknown)(url, init);
    const h = hit as Record<string, unknown> | undefined;
    if (h && typeof h === "object" && "__reject" in h) throw new TypeError("Failed to fetch");
    const isStatus = !!h && typeof h === "object" && "__status" in h;
    const status = isStatus ? (h!.__status as number) : hit === undefined ? 404 : 200;
    const body = isStatus ? h!.__body ?? { detail: "error", code: "error" } : hit ?? { detail: `no fixture for ${url}`, code: "not_found" };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  globalThis.fetch = router as typeof fetch;
  const spy = vi.spyOn(globalThis, "fetch");
  return { spy, calls, bodies };
}

/** Envelope helper for fixtures. */
export const env = <T,>(data: T, source: Source = "lakebase", degraded_reason?: string) =>
  ({ source, as_of: "2026-12-07T07:12:00Z", degraded_reason: degraded_reason ?? null, data });

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location" data-path={`${loc.pathname}${loc.search}`} hidden />;
}

/** Render inside MemoryRouter + AppStateProvider + ToastProvider (providers via `wrapper`, so rerender keeps state). */
export function renderWithApp(ui: ReactElement, { route = "/", path, ...opts }: { route?: string; path?: string } & Omit<RenderOptions, "wrapper"> = {}) {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[route]}>
      <AppStateProvider>
        <ToastProvider>
          <LocationProbe />
          {path ? <Routes><Route path={path} element={children} /><Route path="*" element={<div data-testid="navigated-away" />} /></Routes> : children}
        </ToastProvider>
      </AppStateProvider>
    </MemoryRouter>
  );
  return render(ui, { wrapper: Wrapper, ...opts });
}
