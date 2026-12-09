import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useApi } from "../hooks/useApi";
import { getViewAs, setViewAsStorage } from "../lib/api";
import type { Me, Permissions, Region } from "../lib/types";

export type Theme = "dark" | "light";

export interface AppState {
  theme: Theme;
  toggleTheme: () => void;
  /** Persona an admin views the app as ("DIVISION_HEAD", "REGIONAL_LEAD:APAC", …); null = the real roles. */
  viewAs: string | null;
  setViewAs: (v: string | null) => void;
  /** Changes whenever the effective identity changes — add it to useApi deps of identity-dependent reads. */
  identityKey: string;
  me: Me | null;
  meLoading: boolean;
  meError: string | null;
  reloadMe: () => void;
  /** Effective permissions (safe defaults until /api/me answers: nothing allowed). */
  permissions: Permissions;
}

const Ctx = createContext<AppState | null>(null);

const read = (k: string): string | null => {
  try { return localStorage.getItem(k); } catch { return null; }
};
const write = (k: string, v: string) => {
  try { localStorage.setItem(k, v); } catch { /* private mode */ }
};

export const STORAGE = { theme: "uc12.theme", sidebar: "uc12.sidebarCollapsed" } as const;

const ALL_REGIONS: Region[] = ["Americas", "EEMEA", "APAC"];
export const NO_PERMISSIONS: Permissions = {
  run_job: false, edit_rules: false, triage_sections: [], see_compliance_details: false, admin: false, regions: ALL_REGIONS,
};

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => (read(STORAGE.theme) === "light" ? "light" : "dark"));
  const [viewAs, setViewAsState] = useState<string | null>(() => getViewAs());

  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle("dark", theme === "dark");
    el.classList.toggle("light", theme === "light");
    write(STORAGE.theme, theme);
  }, [theme]);

  const toggleTheme = useCallback(() => setTheme((t) => (t === "dark" ? "light" : "dark")), []);
  const setViewAs = useCallback((v: string | null) => {
    setViewAsStorage(v);
    setViewAsState(v);
  }, []);
  const identityKey = viewAs ?? "self";

  const me = useApi<Me>("/me", [identityKey]);

  // A persisted view-as that the server does not honour (the user is not an admin) is dropped.
  useEffect(() => {
    if (viewAs && me.data && !me.loading && !me.data.is_admin) setViewAs(null);
  }, [viewAs, me.data, me.loading, setViewAs]);

  const value = useMemo<AppState>(() => ({
    theme, toggleTheme, viewAs, setViewAs, identityKey,
    me: me.data, meLoading: me.loading, meError: me.error ? me.error.detail || me.error.message : null, reloadMe: me.reload,
    permissions: me.data?.permissions ?? NO_PERMISSIONS,
  }), [theme, toggleTheme, viewAs, setViewAs, identityKey, me.data, me.loading, me.error, me.reload]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAppState(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAppState must be used inside <AppStateProvider>");
  return v;
}

/** Display label of a role + region ("Regional Lead – APAC"). */
export function roleLabel(role: string | null | undefined, region?: string | null): string {
  if (!role) return "—";
  const base: Record<string, string> = {
    ADMIN: "Admin", DIVISION_HEAD: "Division Head", REGIONAL_LEAD: "Regional Lead", COMPLIANCE: "Compliance",
    REVOPS: "RevOps analyst", VIEWER: "Viewer",
  };
  const b = base[role] ?? role;
  return region ? `${b} – ${region}` : b;
}
