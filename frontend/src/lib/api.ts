// Thin fetch layer for /api. Reads return the Envelope shape (see types.ts); writes throw ApiError
// with the server's {detail, code} so pages can show 400 / 403 / 404 / 409 / 503 distinctly.
// Every request carries the admin's "view as" persona (X-View-As) chosen in the navbar, when one is set.
import type { Envelope, Source } from "./types";

export const VIEW_AS_KEY = "uc12.viewAs";

/** The persona an admin views the app as ("DIVISION_HEAD", "REGIONAL_LEAD:APAC", …), or null for the real roles. */
export function getViewAs(): string | null {
  try { return localStorage.getItem(VIEW_AS_KEY) || null; } catch { return null; }
}

export function setViewAsStorage(v: string | null) {
  try {
    if (v) localStorage.setItem(VIEW_AS_KEY, v);
    else localStorage.removeItem(VIEW_AS_KEY);
  } catch { /* private mode */ }
}

function identityHeaders(): Record<string, string> {
  const v = getViewAs();
  return v ? { "X-View-As": v } : {};
}

/** A fresh idempotency key for one user action. */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class ApiError extends Error {
  status: number;
  code: string;
  detail: string;
  /** The parsed error body. */
  body: unknown;
  constructor(status: number, detail: string, code = "error", body: unknown = null) {
    super(detail || `Request failed (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.body = body;
  }
}

/** Accepts "/me", "me" or "/api/me" and returns "/api/me". */
export function apiUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  const p = path.startsWith("/") ? path : `/${path}`;
  return p.startsWith("/api/") || p === "/api" ? p : `/api${p}`;
}

/** Build "path?a=1&b=x", skipping null / undefined / "" values. */
export function withQuery(path: string, params: Record<string, string | number | boolean | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === "") continue;
    q.set(k, String(v));
  }
  const s = q.toString();
  if (!s) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${s}`;
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function toError(status: number, body: unknown): ApiError {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    const inner = b.detail && typeof b.detail === "object" && !Array.isArray(b.detail) ? (b.detail as Record<string, unknown>) : null;
    const detail = typeof b.detail === "string" ? b.detail
      : inner && typeof inner.detail === "string" ? inner.detail
      : Array.isArray(b.detail) ? b.detail.map((d) => (d && typeof d === "object" && "msg" in d ? String((d as { msg: unknown }).msg) : JSON.stringify(d))).join("; ")
      : `Request failed (${status})`;
    const code = typeof b.code === "string" ? b.code : inner && typeof inner.code === "string" ? inner.code : `http_${status}`;
    return new ApiError(status, detail, code, body);
  }
  return new ApiError(status, typeof body === "string" && body.length < 300 ? body : `Request failed (${status})`, `http_${status}`);
}

export async function apiGet<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { ...init, headers: { Accept: "application/json", ...identityHeaders(), ...(init?.headers || {}) } });
  } catch {
    throw new ApiError(0, "The app backend is unreachable — check your connection and retry.", "network");
  }
  const body = await parse(res);
  if (!res.ok) throw toError(res.status, body);
  return body as T;
}

export async function apiSend<T = unknown>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      ...init,
      method,
      headers: { Accept: "application/json", ...identityHeaders(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(init?.headers || {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "The app backend is unreachable — nothing was saved.", "network");
  }
  const parsed = await parse(res);
  if (!res.ok) throw toError(res.status, parsed);
  return parsed as T;
}

export const apiPost = <T = unknown>(path: string, body?: unknown) => apiSend<T>("POST", path, body);
export const apiPut = <T = unknown>(path: string, body?: unknown) => apiSend<T>("PUT", path, body);

const SOURCES: Source[] = ["lakebase", "warehouse", "live", "synthetic"];

/** True when a response body is the read Envelope ({source, as_of, data}). */
export function isEnvelope(body: unknown): body is Envelope<unknown> {
  return !!body && typeof body === "object" && "data" in (body as object) && SOURCES.includes((body as { source?: Source }).source as Source);
}

/** Human message for any thrown value (ApiError detail first). */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.detail || e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
