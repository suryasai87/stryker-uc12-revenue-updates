import { Eye, Menu, Moon, Sun, UserRound } from "lucide-react";
import { Link } from "react-router-dom";
import { roleLabel, useAppState } from "../context/AppState";
import { LogoMark } from "./Logo";

const SELECT = "h-8 max-w-[14rem] rounded-lg border border-border bg-card/70 px-2 text-ui-xs font-medium text-foreground outline-none hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring";

/** View-as personas an admin can switch to (value = the X-View-As header). */
export const VIEW_AS_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Me (real roles)" },
  { value: "DIVISION_HEAD", label: "Division Head" },
  { value: "REGIONAL_LEAD:Americas", label: "Regional Lead – Americas" },
  { value: "REGIONAL_LEAD:EEMEA", label: "Regional Lead – EEMEA" },
  { value: "REGIONAL_LEAD:APAC", label: "Regional Lead – APAC" },
  { value: "COMPLIANCE", label: "Compliance" },
  { value: "REVOPS", label: "RevOps analyst" },
  { value: "VIEWER", label: "Viewer" },
];

/** Fixed top bar: brand, signed-in user, effective role, admin view-as switcher, theme toggle. */
export function Navbar({ onMenu }: { onMenu: () => void }) {
  const { theme, toggleTheme, me, viewAs, setViewAs } = useAppState();
  const eff = me?.effective;
  const initials = me?.email ? me.email.split("@")[0].split(/[._-]/).filter(Boolean).slice(0, 2).map((s) => s[0]!.toUpperCase()).join("") : "";
  const known = VIEW_AS_OPTIONS.some((o) => o.value === (viewAs ?? ""));
  return (
    <header className="fixed inset-x-0 top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-background/85 px-3 backdrop-blur-md md:px-4" data-testid="navbar">
      <button type="button" onClick={onMenu} className="rounded-md p-1.5 hover:bg-accent md:hidden" aria-label="Open navigation"><Menu size={18} /></button>
      <Link to="/" className="flex min-w-0 items-center gap-2.5" aria-label="Revenue Updates — How It Works">
        <LogoMark />
        <span className="hidden min-w-0 leading-tight sm:block">
          <span className="block truncate text-ui-md font-extrabold tracking-tight">Revenue Updates</span>
          <span className="block truncate text-ui-2xs text-muted-foreground">Division Head · weekly channel intelligence</span>
        </span>
      </Link>

      <div className="ml-auto flex items-center gap-2">
        {eff && (
          <span data-testid="role-chip" title={me?.view_as ? "Effective role while viewing as another persona" : "Your effective role"}
            className={`hidden whitespace-nowrap rounded-full border px-2.5 py-0.5 text-ui-2xs font-bold md:inline-flex md:items-center md:gap-1 ${me?.view_as ? "border-warning/45 bg-warning/10 text-warning" : "border-primary/40 bg-primary/10 text-primary"}`}>
            {me?.view_as && <Eye size={11} aria-hidden />}
            {roleLabel(eff.role, eff.region)}
          </span>
        )}
        {me?.is_admin && (
          <label className="hidden items-center gap-1.5 lg:flex">
            <span className="text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">View as</span>
            <select name="view-as" aria-label="View as persona" className={SELECT} data-testid="view-as"
              value={known ? viewAs ?? "" : ""} onChange={(e) => setViewAs(e.target.value || null)}>
              {VIEW_AS_OPTIONS.map((o) => <option key={o.value || "self"} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        )}
        <button type="button" onClick={toggleTheme} className="grid h-8 w-8 place-items-center rounded-lg border border-border hover:bg-accent"
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} data-testid="theme-toggle">
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>
        {me ? (
          <span className="flex items-center gap-2 rounded-full border border-border bg-card/70 py-0.5 pl-0.5 pr-2.5" data-testid="user-chip"
            title={`Signed in as ${me.email}${me.real_roles.length ? ` · ${me.real_roles.map((r) => roleLabel(r.role, r.region)).join(", ")}` : ""}`}>
            <span className="grid h-7 w-7 place-items-center rounded-full bg-primary/20 text-ui-2xs font-bold text-primary">{initials || <UserRound size={14} />}</span>
            <span className="hidden max-w-[200px] truncate text-ui-xs font-medium xl:inline" data-testid="user-email">{me.email}</span>
            {me.is_admin && <span className="rounded bg-primary/15 px-1.5 text-ui-2xs font-bold text-primary">admin</span>}
          </span>
        ) : (
          <span className="grid h-8 w-8 place-items-center rounded-full border border-border text-muted-foreground" title="Signed-in user unavailable"><UserRound size={15} /></span>
        )}
      </div>
    </header>
  );
}
