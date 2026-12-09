// Shared domain visuals — every page renders money, ranks, regions and ERP sources through these so the weekly
// update, the history, the drawer and the outbox read as one system.
import { ArrowDown, ArrowUp, GitMerge, Minus } from "lucide-react";
import type { Region } from "../lib/types";
import { signedPct, usd } from "../lib/format";
import { Tooltip } from "./Tooltip";

export const REGION_COLOR: Record<Region, string> = {
  Americas: "hsl(var(--region-americas))",
  EEMEA: "hsl(var(--region-eemea))",
  APAC: "hsl(var(--region-apac))",
};

/** Money in compact USD (negative = red with a minus sign) and the exact value in a tooltip. */
export function Money({ value, className = "", plain = false }: { value: number | null | undefined; className?: string; plain?: boolean }) {
  const neg = typeof value === "number" && value < -0.5;
  return (
    <Tooltip width={170} content={<span className="font-mono">{usd(value, true)}</span>}>
      <span className={`num whitespace-nowrap ${neg && !plain ? "text-destructive" : ""} ${className}`} data-testid="money" data-negative={neg ? "true" : undefined}>{usd(value)}</span>
    </Tooltip>
  );
}

/** Signed percent (already ×100), green up / red down. */
export function SignedPct({ value, className = "" }: { value: number | null | undefined; className?: string }) {
  const t = typeof value === "number" ? (value > 0.00001 ? "text-success" : value < -0.00001 ? "text-destructive" : "text-muted-foreground") : "text-muted-foreground";
  return <span className={`num whitespace-nowrap ${t} ${className}`} data-testid="signed-pct">{signedPct(value)}</span>;
}

/** Coloured region pill. */
export function RegionChip({ region }: { region: Region | string | null | undefined }) {
  if (!region) return null;
  const c = REGION_COLOR[region as Region] ?? "hsl(var(--muted-foreground))";
  return (
    <span data-testid="region-chip" className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-ui-2xs font-bold"
      style={{ color: c, borderColor: `color-mix(in srgb, ${c} 45%, transparent)`, background: `color-mix(in srgb, ${c} 12%, transparent)` }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />
      {region}
    </span>
  );
}

const SOURCE: Record<string, { short: string; long: string; cls: string }> = {
  NETSUITE: { short: "NS", long: "Oracle NetSuite", cls: "border-src-ns/45 bg-src-ns/12 text-src-ns" },
  D365: { short: "D365", long: "Microsoft Dynamics 365 F&O", cls: "border-src-d365/45 bg-src-d365/12 text-src-d365" },
};

/** One badge for an ERP source system. */
export function SourceSystemBadge({ system }: { system: string }) {
  const k = system.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = SOURCE[k] ?? SOURCE[k.startsWith("NET") ? "NETSUITE" : k.startsWith("D365") || k.startsWith("DYN") ? "D365" : ""] ?? null;
  return (
    <span title={m?.long ?? system} data-testid="source-badge" data-system={m?.short ?? system}
      className={`inline-flex items-center rounded border px-1 py-px font-mono text-[10px] font-bold leading-tight ${m?.cls ?? "border-border text-muted-foreground"}`}>
      {m?.short ?? system}
    </span>
  );
}

/** NS / D365 badges + a "consolidated" badge when the MDM crosswalk merged records from both ERPs. */
export function SourceSystems({ systems }: { systems: string[] | null | undefined }) {
  const list = Array.isArray(systems) ? systems : [];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {list.map((s) => <SourceSystemBadge key={s} system={s} />)}
      {list.length >= 2 && (
        <span data-testid="consolidated-badge" title="The Global MDM crosswalk resolved duplicate customer records from both ERPs into this golden channel"
          className="inline-flex items-center gap-0.5 rounded border border-primary/40 bg-primary/10 px-1 py-px text-[10px] font-bold leading-tight text-primary">
          <GitMerge size={10} aria-hidden /> consolidated
        </span>
      )}
    </span>
  );
}

/** Rank movement vs the previous digest: ▲3 / ▼2 / – / "new". */
export function RankChange({ rank, prev }: { rank: number | null; prev: number | null }) {
  if (rank === null) return null;
  if (prev === null) {
    return <span data-testid="rank-new" className="rounded bg-info/15 px-1 py-px text-[10px] font-bold uppercase text-info">new</span>;
  }
  const d = prev - rank;
  if (d === 0) return <span data-testid="rank-change" data-dir="same" className="inline-flex items-center text-muted-foreground" title="Same rank as last week"><Minus size={11} aria-label="unchanged" /></span>;
  const up = d > 0;
  return (
    <span data-testid="rank-change" data-dir={up ? "up" : "down"} title={`Rank ${prev} last week`}
      className={`inline-flex items-center gap-px font-mono text-[10.5px] font-semibold ${up ? "text-success" : "text-destructive"}`}>
      {up ? <ArrowUp size={11} aria-hidden /> : <ArrowDown size={11} aria-hidden />}
      <span>{Math.abs(d)}</span>
      <span className="sr-only">{up ? "up" : "down"} from rank {prev}</span>
    </span>
  );
}
