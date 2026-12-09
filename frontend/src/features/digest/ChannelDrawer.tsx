// Channel drill-down (GET /api/channels/{golden_channel_id}): MDM header, weekly net revenue, revenue lines, the
// crosswalk, contracts, compliance (redacted rows say so), watch items with triage, and "Explain with AI".
import { ShieldAlert } from "lucide-react";
import { ReactNode, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Money, RegionChip, SourceSystemBadge } from "../../components/badges";
import { AXIS, GRID, TOOLTIP } from "../../components/chartTheme";
import { Column, DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { ErrorState } from "../../components/ErrorState";
import { SideDrawer } from "../../components/Modal";
import { SkeletonCard } from "../../components/Skeleton";
import { SourcePill } from "../../components/SourcePill";
import { StatusChip } from "../../components/StatusChip";
import { useApi } from "../../hooks/useApi";
import { date, money, num, usd } from "../../lib/format";
import type { ChannelDetail, DigestItem, WatchItem } from "../../lib/types";
import { ExplainPanel } from "./ExplainPanel";
import { WatchItemCard } from "./WatchItemCard";

type Line = ChannelDetail["lines"][number];
type Xref = ChannelDetail["xref"][number];
type Contract = ChannelDetail["contracts"][number];
type Case = ChannelDetail["compliance"][number];

function Block({ title, children, testId, count }: { title: string; children: ReactNode; testId: string; count?: number }) {
  return (
    <section className="space-y-2" data-testid={testId} aria-label={title}>
      <h3 className="flex items-baseline gap-2 text-ui-sm font-bold">{title}{count !== undefined && <span className="font-mono text-ui-2xs font-normal text-muted-foreground">{count}</span>}</h3>
      {children}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="truncate text-ui-xs font-medium">{value}</div>
    </div>
  );
}

function WeeklyChart({ weekly }: { weekly: ChannelDetail["weekly"] }) {
  if (!weekly.length) return <EmptyState compact title="No weekly revenue" message="No invoices or credit memos in the rolling window." />;
  return (
    <div style={{ width: "100%", height: 200 }} data-testid="weekly-chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={weekly} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="iso_week" {...AXIS} tickFormatter={(v) => String(v).replace(/^\d{4}-/, "")} minTickGap={8} />
          <YAxis {...AXIS} width={56} tickFormatter={(v) => usd(Number(v))} />
          <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.5} />
          <Tooltip {...TOOLTIP} cursor={{ fill: "hsl(var(--muted) / 0.4)" }} formatter={(v) => usd(typeof v === "number" ? v : Number(v))} />
          <Bar dataKey="net_usd" name="Net revenue" isAnimationActive={false} radius={[3, 3, 0, 0]}>
            {weekly.map((w) => <Cell key={w.iso_week} fill={w.net_usd < 0 ? "hsl(var(--destructive))" : "hsl(var(--primary))"} data-negative={w.net_usd < 0 ? "true" : "false"} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

const LINE_COLS: Column<Line>[] = [
  { key: "source_system", header: "Source", render: (l) => <SourceSystemBadge system={l.source_system} /> },
  { key: "source_doc", header: "Doc", mono: true },
  { key: "doc_type", header: "Type", render: (l) => <StatusChip status={l.doc_type} tone={l.doc_type === "CREDIT_MEMO" ? "danger" : "success"} label={l.doc_type === "CREDIT_MEMO" ? "credit memo" : "invoice"} /> },
  { key: "doc_date", header: "Date", render: (l) => <span className="num">{date(l.doc_date)}</span> },
  { key: "item_code", header: "Item", render: (l) => <span title={l.item_description}><span className="font-mono">{l.item_code}</span><span className="block max-w-[14rem] truncate text-ui-2xs text-muted-foreground">{l.item_description}</span></span> },
  { key: "amount_local", header: "Local", align: "right", render: (l) => <span className={`num ${l.amount_local < 0 ? "text-destructive" : ""}`}>{money(l.amount_local, l.currency)}</span>, sortValue: (l) => l.amount_local },
  { key: "fx_rate_to_usd", header: "FX", align: "right", render: (l) => <span className="num text-muted-foreground">{num(l.fx_rate_to_usd, 4)}</span> },
  { key: "amount_usd", header: "USD", align: "right", render: (l) => <Money value={l.amount_usd} />, sortValue: (l) => l.amount_usd },
];

const XREF_COLS: Column<Xref>[] = [
  { key: "source_system", header: "Source", render: (x) => <SourceSystemBadge system={x.source_system} /> },
  { key: "source_key", header: "Source record", render: (x) => <span><span className="font-mono">{x.source_key}</span><span className="block text-ui-2xs text-muted-foreground">{x.source_name} · {x.source_legal_entity}</span></span> },
  { key: "match_method", header: "Match", render: (x) => <span className="font-mono text-ui-2xs">{x.match_method}</span> },
  { key: "match_score", header: "Score", align: "right", render: (x) => <span className="num">{num(x.match_score, 2)}</span> },
  { key: "is_survivor", header: "Survivor", render: (x) => (x.is_survivor ? <StatusChip status="SURVIVOR" tone="primary" label="survivor" /> : <span className="text-ui-2xs text-muted-foreground">merged</span>) },
  { key: "xref_status", header: "Status", render: (x) => <StatusChip status={x.xref_status} /> },
];

const CONTRACT_COLS: Column<Contract>[] = [
  { key: "contract_id", header: "Contract", render: (c) => <span><span className="font-mono">{c.contract_id}</span><span className="block text-ui-2xs text-muted-foreground">{c.contract_type} · {c.franchise_scope}</span></span> },
  { key: "start_date", header: "Start", render: (c) => <span className="num">{date(c.start_date)}</span> },
  { key: "end_date", header: "End", render: (c) => <span className="num">{date(c.end_date)}</span> },
  { key: "days_to_end", header: "Days to end", align: "right", render: (c) => <span className={`num ${c.days_to_end !== null && c.days_to_end < 0 ? "text-destructive" : ""}`}>{c.days_to_end ?? "—"}</span>, sortValue: (c) => c.days_to_end },
  { key: "auto_renew", header: "Auto-renew", render: (c) => (c.auto_renew ? "yes" : "no") },
  { key: "contract_status", header: "Status", render: (c) => <StatusChip status={c.contract_status} /> },
];

const CASE_COLS: Column<Case>[] = [
  { key: "case_id", header: "Case", mono: true },
  { key: "case_type", header: "Type", render: (c) => (c.redacted ? (
    <span className="inline-flex items-center gap-1 italic text-muted-foreground" data-testid="case-redacted"><ShieldAlert size={12} aria-hidden /> Restricted to Compliance</span>
  ) : c.case_type ?? "—") },
  { key: "severity", header: "Severity", render: (c) => <StatusChip status={c.severity} /> },
  { key: "case_status", header: "Status", render: (c) => <StatusChip status={c.case_status} /> },
  { key: "opened_date", header: "Opened", render: (c) => <span className="num">{date(c.opened_date)}</span> },
  { key: "owner_function", header: "Owner" },
  { key: "restricts_sales", header: "Sales", render: (c) => (c.restricts_sales ? <StatusChip status="RESTRICTS" tone="danger" label="restricts sales" /> : "—") },
  { key: "summary", header: "Summary", sortable: false, render: (c) => (c.redacted ? <span className="italic text-muted-foreground">Restricted to Compliance</span> : <span className="text-ui-xs">{c.summary ?? "—"}</span>) },
];

function DrawerBody({ channelId, digestId, item }: { channelId: string; digestId: string | null; item: DigestItem | null }) {
  const api = useApi<ChannelDetail | null>(`/channels/${encodeURIComponent(channelId)}`);
  const [override, setOverride] = useState<Record<string, WatchItem>>({});
  const d = api.data;
  if (api.error && !d) return <ErrorState error={api.error} title="This channel could not load" onRetry={api.reload} compact />;
  if (api.loading && !d) return <div className="space-y-3"><SkeletonCard lines={3} /><SkeletonCard lines={6} /></div>;
  if (!d) return <EmptyState title="Channel not found" message={`No golden channel ${channelId} in the governed tables for this view.`} />;
  const c = d.channel;
  const watch = (Array.isArray(d.watch_items) ? d.watch_items : []).map((w) => override[w.item_id] ?? w);
  const onItem = (w: WatchItem) => setOverride((o) => ({ ...o, [w.item_id]: w }));
  return (
    <div className="space-y-5" data-testid="channel-detail">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <RegionChip region={c.region} />
          <StatusChip status={c.lifecycle_status} />
          <StatusChip status={c.legal_status} label={`legal ${c.legal_status.replace(/_/g, " ").toLowerCase()}`} />
          <span className="rounded bg-muted px-1.5 py-px text-ui-2xs font-semibold text-muted-foreground">{c.compliance_tier} tier</span>
        </div>
        <SourcePill source={api.source} as_of={api.as_of} degraded_reason={api.degraded_reason} />
      </div>
      <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/80 bg-card/40 p-3 sm:grid-cols-3" data-testid="channel-header">
        <Fact label="Type" value={c.channel_type} />
        <Fact label="Region" value={`${c.region} · ${c.sub_region}`} />
        <Fact label="Country" value={`${c.country_name} (${c.country})`} />
        <Fact label="Survivorship" value={`${c.survivorship_source} · ${c.survivorship_rule}`} />
        <Fact label="Data steward" value={c.data_steward} />
        <Fact label="MDM record" value={`v${c.record_version}`} />
      </div>

      {digestId && item && (
        <ExplainPanel digestId={digestId} itemKey={item.item_key} onConfirmed={(w) => { onItem(w); api.reload(); }} />
      )}

      <Block title="Watch items" testId="channel-watch" count={watch.length}>
        {watch.length ? watch.map((w) => <WatchItemCard key={w.item_id} item={w} onChanged={onItem} />)
          : <EmptyState compact title="No watch items" message="Nothing is tracked for this channel." />}
      </Block>

      <Block title="Weekly net revenue (USD)" testId="channel-weekly">
        <ErrorBoundary label="The weekly chart"><WeeklyChart weekly={Array.isArray(d.weekly) ? d.weekly : []} /></ErrorBoundary>
      </Block>

      <Block title="Revenue lines" testId="channel-lines" count={d.lines?.length ?? 0}>
        <DataTable columns={LINE_COLS} rows={d.lines ?? []} rowKey={(l) => l.line_id} dense maxHeight={300} caption="Revenue lines" testId="lines-table"
          initialSort={{ key: "doc_date", dir: "desc" }} empty={<EmptyState compact title="No revenue lines" message="No invoices or credit memos in the window." />} />
      </Block>

      <Block title="MDM crosswalk" testId="channel-xref" count={d.xref?.length ?? 0}>
        <p className="text-ui-2xs text-muted-foreground">Source records from NetSuite and Dynamics 365 resolved to golden channel <span className="font-mono">{c.golden_channel_id}</span>.</p>
        <DataTable columns={XREF_COLS} rows={d.xref ?? []} rowKey={(x) => `${x.source_system}:${x.source_key}`} dense caption="MDM crosswalk" testId="xref-table"
          empty={<EmptyState compact title="No crosswalk entries" />} />
      </Block>

      <Block title="Contracts" testId="channel-contracts" count={d.contracts?.length ?? 0}>
        <DataTable columns={CONTRACT_COLS} rows={d.contracts ?? []} rowKey={(x) => x.contract_id} dense caption="Contracts" testId="contracts-detail-table"
          empty={<EmptyState compact title="No contracts" message="The MDM holds no contract for this channel." />} />
      </Block>

      <Block title="Compliance cases" testId="channel-compliance" count={d.compliance?.length ?? 0}>
        <DataTable columns={CASE_COLS} rows={d.compliance ?? []} rowKey={(x) => x.case_id} dense caption="Compliance cases" testId="cases-table"
          empty={<EmptyState compact title="No compliance cases" />} />
      </Block>
    </div>
  );
}

/** The drawer shell; the body fetches when a channel is chosen. */
export function ChannelDrawer({ target, digestId, onClose }: {
  target: { channelId: string; name: string; item: DigestItem | null } | null; digestId: string | null; onClose: () => void;
}) {
  return (
    <SideDrawer open={!!target} onClose={onClose} testId="channel-drawer" width={880}
      title={target?.name ?? ""}
      subtitle={target ? <span className="font-mono">{target.channelId}{target.item ? ` · ${target.item.section.replace(/_/g, " ").toLowerCase()} · ${target.item.region}` : ""}</span> : null}>
      {target && (
        <ErrorBoundary label="The channel drawer" resetKey={target.channelId}>
          <DrawerBody key={target.channelId} channelId={target.channelId} digestId={digestId} item={target.item} />
        </ErrorBoundary>
      )}
    </SideDrawer>
  );
}
