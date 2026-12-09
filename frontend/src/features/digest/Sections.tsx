// The four numbered sections of a digest. Every row is clickable and opens the channel drawer.
import { motion } from "framer-motion";
import { CalendarClock, Gavel, ShieldAlert, TrendingDown, TrendingUp, TriangleAlert } from "lucide-react";
import { ReactNode } from "react";
import { Money, RankChange, REGION_COLOR, SourceSystems } from "../../components/badges";
import { Card } from "../../components/Card";
import { Column, DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { StatusChip } from "../../components/StatusChip";
import { date } from "../../lib/format";
import type { DigestItem, Region } from "../../lib/types";

export type OpenChannel = (item: DigestItem) => void;

/** "1 · Top 10 and Bottom 10 per region" style section heading. */
export function SectionHeading({ n, title, subtitle, icon, testId }: { n: number; title: string; subtitle?: ReactNode; icon?: ReactNode; testId?: string }) {
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut" }}
      className="flex items-start gap-3 pt-2" data-testid={testId}>
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary text-ui-sm font-extrabold text-primary-foreground" aria-hidden>{n}</span>
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-ui-lg font-extrabold leading-tight tracking-tight">
          <span className="sr-only">{n}. </span>{title}{icon && <span className="text-muted-foreground">{icon}</span>}
        </h2>
        {subtitle && <p className="mt-0.5 text-ui-xs text-muted-foreground">{subtitle}</p>}
      </div>
    </motion.div>
  );
}

function RankedTable({ title, rows, onOpen, icon, testId, tone }: { title: string; rows: DigestItem[]; onOpen: OpenChannel; icon: ReactNode; testId: string; tone: "up" | "down" }) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <div className={`mb-1.5 flex items-center gap-1.5 text-ui-2xs font-bold uppercase tracking-wide ${tone === "up" ? "text-success" : "text-warning"}`}>
        {icon}{title}
      </div>
      {rows.length === 0 ? (
        <EmptyState compact title="No channels" message="Nothing ranked in this list this week." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border/80">
          <table className="w-full border-collapse text-ui-xs">
            <caption className="sr-only">{title}</caption>
            <thead className="bg-card/80">
              <tr className="text-ui-2xs uppercase tracking-wide text-muted-foreground">
                <th scope="col" className="px-2 py-1.5 text-right font-bold">#</th>
                <th scope="col" className="px-1 py-1.5 text-left font-bold"><span className="sr-only">Rank change</span></th>
                <th scope="col" className="px-2 py-1.5 text-left font-bold">Channel</th>
                <th scope="col" className="px-2 py-1.5 text-right font-bold">Net USD</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.item_key} data-testid="ranked-row" data-channel={r.golden_channel_id} onClick={() => onOpen(r)}
                  className="cursor-pointer border-t border-border/50 align-top hover:bg-accent/60 focus-within:bg-accent/60">
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-muted-foreground">{r.rank ?? "—"}</td>
                  <td className="px-1 py-1.5"><RankChange rank={r.rank} prev={r.prev_rank} /></td>
                  <td className="min-w-0 px-2 py-1.5">
                    <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(r); }} title={`Open ${r.channel_name}`}
                      className="rounded text-left font-semibold leading-snug hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                      {r.channel_name}
                    </button>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-ui-2xs text-muted-foreground">
                      <span>{r.channel_type}</span><span aria-hidden>·</span><span title={r.country_name}>{r.country}</span>
                      <SourceSystems systems={r.source_systems} />
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right"><Money value={r.net_usd} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Section 1: one panel per region with its Top N and Bottom N. */
export function TopBottomSection({ regions, top, bottom, topN, bottomN, onOpen }: {
  regions: Region[]; top: Partial<Record<Region, DigestItem[]>>; bottom: Partial<Record<Region, DigestItem[]>>; topN: number; bottomN: number; onOpen: OpenChannel;
}) {
  return (
    <div className="grid gap-4 2xl:grid-cols-3 xl:grid-cols-2">
      {regions.map((r, i) => (
        <Card key={r} delay={i} testId={`region-panel-${r}`}
          title={<span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: REGION_COLOR[r] }} aria-hidden />{r}</span>}>
          <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-1">
            <RankedTable title={`Top ${topN}`} rows={top[r] ?? []} onOpen={onOpen} icon={<TrendingUp size={12} />} testId={`top-${r}`} tone="up" />
            <RankedTable title={`Bottom ${bottomN}`} rows={bottom[r] ?? []} onOpen={onOpen} icon={<TrendingDown size={12} />} testId={`bottom-${r}`} tone="down" />
          </div>
        </Card>
      ))}
    </div>
  );
}

const channelCol: Column<DigestItem> = {
  key: "channel_name", header: "Channel",
  render: (r) => (
    <div className="min-w-[12rem]">
      <div className="font-semibold leading-snug">{r.channel_name}</div>
      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-ui-2xs text-muted-foreground">
        <span className="font-mono">{r.golden_channel_id}</span><span aria-hidden>·</span><span>{r.channel_type}</span><span aria-hidden>·</span><span title={r.country_name}>{r.country}</span>
        <SourceSystems systems={r.source_systems} />
      </div>
    </div>
  ),
};
const regionCol: Column<DigestItem> = { key: "region", header: "Region" };
const statusCol: Column<DigestItem> = {
  key: "watch_status", header: "Watch status", render: (r) => <StatusChip status={r.watch_status} />,
  sortValue: (r) => r.watch_status ?? "",
};
const severityCol: Column<DigestItem> = { key: "severity", header: "Severity", render: (r) => <StatusChip status={r.severity} />, sortValue: (r) => SEV_RANK[r.severity ?? ""] ?? 9 };
const SEV_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };

/** Section 2: active channels with zero or negative sales. */
export function ZeroNegativeSection({ rows, onOpen }: { rows: DigestItem[]; onOpen: OpenChannel }) {
  const cols: Column<DigestItem>[] = [
    channelCol, regionCol,
    { key: "flag", header: "Flag", render: (r) => <StatusChip status={r.flag} /> },
    { key: "net_usd", header: "Net USD", align: "right", render: (r) => <Money value={r.net_usd} />, sortValue: (r) => r.net_usd },
    { key: "invoice_usd", header: "Invoices", align: "right", render: (r) => <Money value={r.invoice_usd} plain />, sortValue: (r) => r.invoice_usd },
    { key: "credit_usd", header: "Credit memos", align: "right", render: (r) => <Money value={r.credit_usd} plain />, sortValue: (r) => r.credit_usd },
    { key: "detail", header: "Why", sortable: false, render: (r) => <span className="text-ui-xs text-muted-foreground">{r.detail}</span> },
    statusCol,
  ];
  return (
    <Card testId="section-zero-negative" delay={1}>
      <DataTable columns={cols} rows={rows} rowKey={(r) => r.item_key} onRowClick={onOpen} dense caption="Active channels with zero or negative sales" testId="zero-negative-table"
        empty={<EmptyState compact title="No active channel at zero or below" message="Every active channel sold more than it credited over the window." />} />
    </Card>
  );
}

function DaysBar({ days, horizon, flag }: { days: number | null; horizon: number; flag: string | null }) {
  if (days === null) return <span className="text-muted-foreground">—</span>;
  const expired = days < 0 || flag === "EXPIRED_SELLING";
  const share = expired ? 1 : Math.max(0.04, Math.min(1, 1 - days / Math.max(1, horizon)));
  const color = expired ? "hsl(var(--destructive))" : days <= 30 ? "hsl(var(--warning))" : "hsl(var(--info))";
  return (
    <div className="flex min-w-[9rem] items-center gap-2" data-testid="days-bar" data-expired={expired ? "true" : "false"}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className="h-full rounded-full" style={{ width: `${share * 100}%`, background: color }} />
      </div>
      <span className={`whitespace-nowrap font-mono text-ui-2xs font-semibold ${expired ? "text-destructive" : ""}`}>
        {expired ? `expired ${Math.abs(days)} d ago` : `${days} d`}
      </span>
    </div>
  );
}

/** Section 3: contracts ending within the horizon, and channels selling on an expired contract. */
export function ContractsSection({ rows, horizon, onOpen }: { rows: DigestItem[]; horizon: number; onOpen: OpenChannel }) {
  const cols: Column<DigestItem>[] = [
    channelCol, regionCol,
    { key: "contract_type", header: "Contract", render: (r) => (
      <div><div className="text-ui-xs font-semibold">{r.contract_type ?? "—"}</div><div className="font-mono text-ui-2xs text-muted-foreground">{r.contract_id}</div></div>
    ) },
    { key: "days_to_end", header: "Days to end", render: (r) => <DaysBar days={r.days_to_end} horizon={horizon} flag={r.flag} />, sortValue: (r) => r.days_to_end },
    { key: "contract_end_date", header: "End date", render: (r) => <span className="num">{date(r.contract_end_date)}</span> },
    { key: "auto_renew", header: "Renewal", render: (r) => (r.auto_renew === null ? <span className="text-muted-foreground">—</span>
      : <StatusChip status={r.auto_renew ? "AUTO_RENEW" : "NO_AUTO_RENEW"} tone={r.auto_renew ? "success" : "warning"} label={r.auto_renew ? "auto-renew" : "no auto-renew"} />) },
    { key: "flag", header: "Flag", render: (r) => <StatusChip status={r.flag} tone={r.flag === "EXPIRED_SELLING" ? "danger" : undefined} label={r.flag === "EXPIRED_SELLING" ? "expired · still selling" : undefined} /> },
    { key: "net_usd", header: "Net USD", align: "right", render: (r) => <Money value={r.net_usd} />, sortValue: (r) => r.net_usd },
    statusCol,
  ];
  return (
    <Card testId="section-contracts" delay={1}>
      <DataTable columns={cols} rows={rows} rowKey={(r) => r.item_key} onRowClick={onOpen} dense caption="Expiring contracts" testId="contracts-table"
        initialSort={{ key: "days_to_end", dir: "asc" }}
        empty={<EmptyState compact title="No contract ends inside the horizon" message={`No ACTIVE or IN_RENEWAL contract ends within ${horizon} days, and no channel sells on an expired one.`} />} />
    </Card>
  );
}

/** Section 4: legal and compliance — case types are replaced by the redaction note for views without detail. */
export function ComplianceSection({ rows, onOpen }: { rows: DigestItem[]; onOpen: OpenChannel }) {
  const cols: Column<DigestItem>[] = [
    channelCol, regionCol, severityCol,
    { key: "flag", header: "Issue", render: (r) => <StatusChip status={r.flag} /> },
    { key: "case_count", header: "Cases", align: "right", render: (r) => <span className="num">{r.case_count ?? "—"}</span>, sortValue: (r) => r.case_count },
    { key: "case_types", header: "Case types", sortable: false, render: (r) => (r.redacted ? (
      <span className="inline-flex items-center gap-1 text-ui-xs italic text-muted-foreground" data-testid="redacted">
        <ShieldAlert size={12} aria-hidden /> {r.detail || "Restricted to Compliance"}
      </span>
    ) : (
      <span className="text-ui-xs">{(r.case_types ?? []).join(" · ") || "—"}</span>
    )) },
    { key: "restricts_sales", header: "Sales", render: (r) => (r.restricts_sales ? <StatusChip status="RESTRICTS_SALES" tone="danger" label="restricts sales" />
      : r.restricts_sales === false ? <span className="text-ui-2xs text-muted-foreground">not restricted</span> : <span className="text-muted-foreground">—</span>) },
    { key: "net_usd", header: "Net at risk", align: "right", render: (r) => <Money value={r.net_usd} />, sortValue: (r) => r.net_usd },
    statusCol,
  ];
  return (
    <Card testId="section-compliance" delay={1}>
      <DataTable columns={cols} rows={rows} rowKey={(r) => r.item_key} onRowClick={onOpen} dense caption="Legal and compliance issues" testId="compliance-table"
        initialSort={{ key: "severity", dir: "asc" }}
        empty={<EmptyState compact title="No legal or compliance issue" message="No open MDM case, legal review or block on an active channel." />} />
    </Card>
  );
}

export const SECTION_ICONS = { top: <TrendingUp size={16} />, zero: <TriangleAlert size={16} />, contracts: <CalendarClock size={16} />, compliance: <Gavel size={16} /> };
