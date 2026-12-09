// The How It Works diagram: four horizontal lanes (A sources · B Unity Catalog · C weekly publish · D the app) on one
// canvas. Coordinates are in diagram units (W × H); FlowDiagram scales the whole canvas down to the container.
import {
  Bot, Building2, CalendarClock, Database, Gem, Layers, MessageSquareText, MessagesSquare, Network, Send, Sparkles, Target, UserRound,
} from "lucide-react";
import type { FlowEdge, FlowNode, FlowZone } from "../../components/FlowDiagram";

export const W = 1240;
export const H = 712;

export const TEAL = "hsl(var(--db-teal))";
export const PRIMARY = "hsl(var(--primary))";
export const ORANGE = "hsl(var(--db-orange))";
export const VIOLET = "hsl(var(--violet))";
export const TEAMS = "hsl(var(--teams))";
const EXTERNAL = "hsl(var(--muted-foreground))";
const NS = "hsl(var(--src-ns))";
const D365 = "hsl(var(--src-d365))";
const IC = { size: 14 } as const;

/** Horizontal lane bands drawn behind the diagram. */
export interface Band {
  id: "A" | "B" | "C" | "D";
  y: number;
  h: number;
  color: string;
  label: string;
  hint: string;
}

export const BANDS: Band[] = [
  { id: "A", y: 0, h: 170, color: EXTERNAL, label: "A · Sources", hint: "systems of record, outside the platform" },
  { id: "B", y: 180, h: 170, color: TEAL, label: "B · Unity Catalog", hint: "bronze → silver → gold, governed" },
  { id: "C", y: 360, h: 170, color: ORANGE, label: "C · Weekly publish", hint: "one serverless job, then the Teams card" },
  { id: "D", y: 540, h: 172, color: PRIMARY, label: "D · The app", hint: "read, ask, explain, triage" },
];

/** Dashed boundary of the Databricks platform — the ERPs, MDM, Teams and the reader sit outside it. */
export const ZONE: FlowZone = {
  points: [[4, 176], [W - 4, 176], [W - 4, 356], [656, 356], [656, 536], [960, 536], [960, H - 4], [4, H - 4]],
  label: "Databricks platform",
  color: "hsl(var(--muted-foreground))",
};

function Chip({ children, color }: { children: string; color: string }) {
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded-full border px-1.5 py-px text-[9.5px] font-bold leading-tight"
      style={{ color, borderColor: `color-mix(in srgb, ${color} 40%, transparent)`, background: `color-mix(in srgb, ${color} 10%, transparent)` }}>
      {children}
    </span>
  );
}

const chips = (color: string, items: string[]) => (
  <div className="mt-auto flex flex-wrap gap-1">{items.map((c) => <Chip key={c} color={color}>{c}</Chip>)}</div>
);

const A = 46;
const B = 226;
const C = 406;
const D = 588;
const HN = 112;

export const NODES: FlowNode[] = [
  // ---- lane A: sources (outside)
  { id: "ns", x: 40, y: A, w: 250, h: HN, step: 1, title: "Oracle NetSuite", icon: <Building2 {...IC} />, accent: NS,
    subtitle: "Subsidiaries · customers/partners · invoices & credit memos",
    body: chips(NS, ["Americas · APAC entities", "outside the platform"]) },
  { id: "d365", x: 330, y: A, w: 250, h: HN, step: 2, title: "Microsoft Dynamics 365 F&O", icon: <Building2 {...IC} />, accent: D365,
    subtitle: "CustTable · CustInvoiceJour / CustInvoiceTrans",
    body: chips(D365, ["EEMEA legal entities", "outside the platform"]) },
  { id: "mdm", x: 640, y: A, w: 440, h: HN, step: 3, title: "Global MDM", icon: <Gem {...IC} />, accent: EXTERNAL,
    subtitle: "The conformance box both ERPs answer to",
    body: chips(EXTERNAL, ["golden channels", "crosswalk", "region hierarchy", "contracts", "compliance", "FX"]) },

  // ---- lane B: Unity Catalog medallion
  { id: "bronze", x: 40, y: B, w: 250, h: HN, step: 4, title: "Bronze", icon: <Database {...IC} />, accent: TEAL,
    subtitle: "Extracts as delivered — native field names (foreignamount, LINEAMOUNT, ACCOUNTNUM…)" },
  { id: "silver", x: 430, y: B, w: 330, h: HN, step: 5, title: "Silver", icon: <Layers {...IC} />, accent: TEAL,
    subtitle: "Conformed revenue lines",
    body: chips(TEAL, ["MDM crosswalk resolves cross-ERP duplicates", "FX → USD", "NetSuite sign convention", "DQ exceptions"]) },
  { id: "gold", x: 880, y: B, w: 330, h: HN, step: 6, title: "Gold", icon: <Target {...IC} />, accent: TEAL,
    subtitle: "Decision-ready facts",
    body: chips(TEAL, ["weekly channel revenue", "scorecard", "weekly update facts", "DQ results"]) },

  // ---- lane C: weekly publish
  { id: "job", x: 40, y: C, w: 250, h: HN, step: 7, title: "Weekly job", icon: <CalendarClock {...IC} />, accent: ORANGE,
    subtitle: "stryker-uc12-revenue-updates-weekly · serverless",
    body: chips(ORANGE, ["Mon 07:00 UTC", "paused", "Run now from the app"]) },
  { id: "lakebase", x: 360, y: C, w: 260, h: HN, step: 8, title: "Lakebase", icon: <Database {...IC} />, accent: ORANGE,
    subtitle: "The app's operational state in Postgres",
    body: chips(ORANGE, ["digests", "watch items", "outbox", "roles"]) },
  { id: "teams", x: 690, y: C, w: 240, h: HN, step: 9, title: "Teams adapter", icon: <Send {...IC} />, accent: TEAMS,
    subtitle: "Adaptive Card per digest and alert",
    body: chips(TEAMS, ["SIMULATED when no webhook"]) },

  // ---- lane D: the app
  { id: "genie", x: 40, y: D, w: 250, h: HN, step: 12, title: "Genie space", icon: <MessageSquareText {...IC} />, accent: VIOLET,
    subtitle: "Natural-language SQL over the gold tables", body: chips(VIOLET, ["follow-up questions", "governed by Unity Catalog"]) },
  { id: "app", x: 360, y: D, w: 260, h: HN, step: 11, title: "The app", icon: <Sparkles {...IC} />, accent: PRIMARY,
    subtitle: "Weekly Update · History · Chat — reads Lakebase + Gold", body: chips(PRIMARY, ["you are here"]) },
  { id: "agent", x: 690, y: D, w: 240, h: HN, step: 13, title: "Agent", icon: <Bot {...IC} />, accent: PRIMARY,
    subtitle: "claude-sonnet-5 · read-only tools", body: chips(PRIMARY, ["explains", "proposes", "you confirm"]) },
  { id: "dh", x: 1000, y: D, w: 210, h: HN, step: 10, title: "Division Head", icon: <UserRound {...IC} />, accent: EXTERNAL,
    subtitle: "Reads the Monday card, drills into the app", body: chips(EXTERNAL, ["+ regional leads", "+ compliance"]) },
];

export const EDGES: FlowEdge[] = [
  // A → B
  { from: "ns", to: "bronze", fromSide: "bottom", toSide: "top", color: NS, dots: 2, label: "native fields" },
  { from: "d365", to: "bronze", fromSide: "bottom", toSide: "top", toAt: 0.75, color: D365, dots: 2 },
  { from: "mdm", to: "silver", fromSide: "bottom", toSide: "top", fromAt: 0.3, toAt: 0.7, color: EXTERNAL, dots: 2, label: "golden ids · FX" },
  // B
  { from: "bronze", to: "silver", color: TEAL, dots: 2, label: "conform" },
  { from: "silver", to: "gold", color: TEAL, dots: 2, label: "weekly facts" },
  // C
  { from: "job", to: "bronze", fromSide: "top", toSide: "bottom", color: ORANGE, dots: 1, dashed: true, label: "orchestrates" },
  { from: "gold", to: "lakebase", fromSide: "bottom", toSide: "top", fromAt: 0.3, toAt: 0.7, color: ORANGE, dots: 3, label: "publish_digest" },
  { from: "lakebase", to: "teams", color: TEAMS, dots: 2, label: "outbox" },
  { from: "teams", to: "dh", fromSide: "right", toSide: "top", color: TEAMS, dots: 2, label: "Adaptive Card" },
  // D
  { from: "lakebase", to: "app", fromSide: "bottom", toSide: "top", color: PRIMARY, dots: 2, label: "digests · watch items" },
  { from: "app", to: "genie", fromSide: "left", toSide: "right", color: VIOLET, dots: 2, label: "ask" },
  { from: "app", to: "agent", color: PRIMARY, dots: 2, label: "explain" },
  { from: "agent", to: "lakebase", fromSide: "top", toSide: "bottom", toAt: 0.8, color: PRIMARY, dots: 1, dashed: true, label: "confirmed writes only" },
  { from: "dh", to: "agent", fromSide: "left", toSide: "right", color: EXTERNAL, dots: 1, dashed: true },
];

export interface StepGroup {
  id: string;
  range: string;
  title: string;
  color: string;
  nodes: string[];
  text: string;
}

export const STEP_GROUPS: StepGroup[] = [
  {
    id: "sources", range: "1–3", title: "Two ERPs, one MDM", color: EXTERNAL, nodes: ["ns", "d365", "mdm"],
    text: "NetSuite and Dynamics 365 export invoices and credit memos with their native field names. The Global MDM publishes the golden channels, the cross-ERP crosswalk, the region hierarchy, contracts, compliance cases and FX rates.",
  },
  {
    id: "medallion", range: "4–6", title: "Conform in Unity Catalog", color: TEAL, nodes: ["bronze", "silver", "gold"],
    text: "Bronze keeps the extracts as delivered. Silver resolves duplicates across the ERPs through the MDM crosswalk, converts to USD and fixes NetSuite's sign convention; exceptions are kept, not dropped. Gold holds the weekly channel facts.",
  },
  {
    id: "publish", range: "7–10", title: "Publish every Monday", color: ORANGE, nodes: ["job", "lakebase", "teams", "dh"],
    text: "One serverless job rebuilds silver and gold and publishes the digest, its watch items and the Teams outbox into Lakebase. The Teams adapter posts an Adaptive Card — simulated until a webhook is configured.",
  },
  {
    id: "app", range: "11–13", title: "Ask, explain, act", color: PRIMARY, nodes: ["app", "genie", "agent"],
    text: "The app shows the four answers per region, drills into any channel, answers follow-up questions through Genie and asks the agent to explain an item. The agent only reads; any triage it proposes is written after you confirm.",
  },
];

export const QUESTIONS: { n: number; title: string; text: string; icon: typeof Network }[] = [
  { n: 1, title: "Top 10 and bottom 10 per region", text: "By rolling 13-week net revenue (invoices − credit memos, USD); bottom 10 = the lowest positive sellers not already in the top 10.", icon: Target },
  { n: 2, title: "Active channels with zero or negative sales", text: "MDM lifecycle ACTIVE, but net ≤ 0 over the window — returns, stalled partners or mis-mapped customers.", icon: Network },
  { n: 3, title: "Contracts expiring within 90 days", text: "ACTIVE / IN_RENEWAL contracts ending inside the horizon, plus channels still invoicing after their only contract expired.", icon: CalendarClock },
  { n: 4, title: "Legal and compliance issues", text: "Open MDM compliance cases or legal status UNDER_REVIEW / BLOCKED — including MDM blocks the invoicing ERP never received.", icon: MessagesSquare },
];
