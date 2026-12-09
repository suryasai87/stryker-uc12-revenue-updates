import type { LucideIcon } from "lucide-react";
import { BellRing, CalendarCheck2, FileSpreadsheet, GitBranch, History, MessagesSquare, ShieldCheck, Waypoints, Workflow } from "lucide-react";
import type { Permissions } from "../lib/types";

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  /** Only shown when this returns true for the effective permissions. */
  visible?: (p: Permissions) => boolean;
}
export interface NavSection {
  id: string;
  label: string;
  items: NavItem[];
}

/** Sidebar sections — How It Works is first and the index route. */
export const NAV: NavSection[] = [
  { id: "overview", label: "Overview", items: [
    { path: "/", label: "How It Works", icon: Workflow },
  ] },
  { id: "updates", label: "Updates", items: [
    { path: "/weekly", label: "Weekly Update", icon: CalendarCheck2 },
    { path: "/history", label: "Digest history", icon: History },
    { path: "/chat", label: "Chat", icon: MessagesSquare },
  ] },
  { id: "operate", label: "Operate", items: [
    { path: "/mapping", label: "Mapping docs", icon: FileSpreadsheet },
    { path: "/pipelines", label: "Pipelines", icon: GitBranch },
    { path: "/alerting", label: "Alerting & Teams", icon: BellRing },
    { path: "/data-model", label: "Data model", icon: Waypoints },
    { path: "/admin", label: "Admin", icon: ShieldCheck, visible: (p) => p.admin },
  ] },
];

export function isActive(itemPath: string, pathname: string): boolean {
  if (itemPath === "/") return pathname === "/";
  return pathname === itemPath || pathname.startsWith(`${itemPath}/`);
}
