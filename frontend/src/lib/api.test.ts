import { describe, expect, it } from "vitest";
import { env, stubFetch } from "../test/render";
import { ApiError, apiGet, apiPost, isEnvelope, VIEW_AS_KEY } from "./api";

describe("api client", () => {
  it("adds X-View-As only when a persona is stored", async () => {
    const { bodies } = stubFetch({ "/api/me": env({}) });
    await apiGet("/me");
    expect(bodies[0].headers["X-View-As"]).toBeUndefined();
    localStorage.setItem(VIEW_AS_KEY, "COMPLIANCE");
    await apiGet("me");
    expect(bodies[1].url).toBe("/api/me");
    expect(bodies[1].headers["X-View-As"]).toBe("COMPLIANCE");
  });

  it("turns error bodies into ApiError with status, detail and code", async () => {
    stubFetch({
      "POST /api/watch-items/x/action": { __status: 403, __body: { detail: "This view may not act on COMPLIANCE items", code: "forbidden" } },
      "/api/down": { __reject: true },
    });
    const e = await apiPost("/watch-items/x/action", { action: "ACKNOWLEDGE" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).status).toBe(403);
    expect((e as ApiError).code).toBe("forbidden");
    expect((e as ApiError).detail).toBe("This view may not act on COMPLIANCE items");
    const n = await apiGet("/down").catch((x: unknown) => x);
    expect((n as ApiError).code).toBe("network");
  });

  it("recognises envelopes from every tier", () => {
    for (const s of ["lakebase", "warehouse", "live", "synthetic"]) expect(isEnvelope({ source: s, as_of: null, data: 1 })).toBe(true);
    expect(isEnvelope({ data: 1 })).toBe(false);
  });
});
