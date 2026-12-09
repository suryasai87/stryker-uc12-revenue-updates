import { ArrowLeft, History as HistoryIcon } from "lucide-react";
import { useMemo } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Money, REGION_COLOR, SignedPct } from "../../components/badges";
import { Card } from "../../components/Card";
import { AXIS, GRID, TOOLTIP } from "../../components/chartTheme";
import { Column, DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { ErrorState } from "../../components/ErrorState";
import { PageHeader } from "../../components/PageHeader";
import { SkeletonCard } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { DigestView, WowPanel } from "../../features/digest/DigestView";
import { useApi } from "../../hooks/useApi";
import { dateTime, usd } from "../../lib/format";
import { REGIONS, type Digest, type DigestListItem } from "../../lib/types";

const TRIGGER: Record<string, string> = { SCHEDULE: "scheduled", APP_RUN_NOW: "run now", BACKFILL: "backfill", MANUAL: "manual", LIVE_FROM_GOLD: "live from gold" };

/** Net revenue by region across digests (oldest → newest), from each digest's summary.regions. */
export function regionSeries(list: DigestListItem[]): Record<string, string | number | null>[] {
  return [...list].sort((a, b) => a.as_of_week_end.localeCompare(b.as_of_week_end)).map((d) => {
    const row: Record<string, string | number | null> = { iso_week: d.iso_week };
    for (const r of REGIONS) row[r] = d.summary?.regions?.find((x) => x.region === r)?.net_usd ?? null;
    return row;
  });
}

function RegionChart({ list }: { list: DigestListItem[] }) {
  const data = useMemo(() => regionSeries(list), [list]);
  if (data.length < 1) return null;
  return (
    <Card title="Net revenue by region" subtitle="Rolling-window net revenue in each published digest" delay={1} testId="region-chart">
      <div style={{ width: "100%", height: 240 }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 4 }}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="iso_week" {...AXIS} minTickGap={16} />
            <YAxis {...AXIS} width={60} tickFormatter={(v) => usd(Number(v))} />
            <Tooltip {...TOOLTIP} formatter={(v) => usd(typeof v === "number" ? v : Number(v))} />
            <Legend wrapperStyle={{ fontSize: 11 }} iconType="plainline" />
            {REGIONS.map((r) => <Line key={r} type="monotone" dataKey={r} name={r} stroke={REGION_COLOR[r]} strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} />)}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}

function DigestList() {
  const api = useApi<DigestListItem[]>("/digests");
  const navigate = useNavigate();
  const list = useMemo(() => (Array.isArray(api.data) ? [...api.data].sort((a, b) => b.published_at.localeCompare(a.published_at)) : []), [api.data]);
  const cols: Column<DigestListItem>[] = [
    { key: "iso_week", header: "Week", render: (d) => (
      <div className="min-w-[13rem]"><div className="whitespace-nowrap font-semibold">{d.week_label}</div><div className="font-mono text-ui-2xs text-muted-foreground">{d.digest_id}{d.is_current ? " · current" : ""}</div></div>
    ), sortValue: (d) => d.as_of_week_end },
    { key: "trigger", header: "Trigger", render: (d) => <StatusChip status={d.trigger} label={TRIGGER[d.trigger] ?? d.trigger} /> },
    { key: "requested_by", header: "Requested by", render: (d) => <span className="text-ui-xs">{d.requested_by ?? "schedule"}</span> },
    { key: "published_at", header: "Published", render: (d) => <span className="num whitespace-nowrap text-ui-xs">{dateTime(d.published_at)}</span> },
    { key: "total", header: "Net revenue", align: "right", render: (d) => <Money value={d.summary?.total_net_usd} />, sortValue: (d) => d.summary?.total_net_usd ?? null },
    { key: "wow", header: "WoW", align: "right", render: (d) => <SignedPct value={d.summary?.wow_pct} />, sortValue: (d) => d.summary?.wow_pct ?? null },
    { key: "counts", header: "Watch counts", title: "Zero / negative · expiring contracts · compliance", sortable: false, render: (d) => (
      <span className="whitespace-nowrap font-mono text-ui-xs" title="zero / negative · expiring contracts · compliance">{(d.summary?.zero_count ?? 0) + (d.summary?.negative_count ?? 0)} · {d.summary?.expiring_count ?? 0} · {d.summary?.compliance_count ?? 0}</span>
    ) },
    { key: "moves", header: "WoW moves", title: "Entered top · exited top · new watch · resolved watch", sortable: false, render: (d) => (
      <span className="whitespace-nowrap font-mono text-ui-xs" title="entered top · exited top · new watch · resolved watch">{d.top_entered} · {d.top_exited} · {d.new_watch} · {d.resolved_watch}</span>
    ) },
    { key: "headline", header: "Headline", sortable: false, render: (d) => <span className="line-clamp-2 block min-w-[16rem] max-w-[24rem] text-ui-xs text-muted-foreground">{d.wow_headline?.[0] ?? "—"}</span> },
  ];
  return (
    <div className="space-y-4" data-testid="history-list">
      <PageHeader eyebrow="Updates" title="Digest history" icon={<HistoryIcon size={18} />} meta={api}
        why="Every published weekly update, newest first — what changed week over week, who triggered it, and the run that produced it. Open one to see it exactly as it was published." />
      {api.error && !list.length ? <ErrorState error={api.error} title="The digest history could not load" onRetry={api.reload} />
        : api.loading && !list.length ? <SkeletonCard lines={6} />
        : !list.length ? <EmptyState title="No digests yet" message="The first one appears after the weekly job runs." action={<Link to="/pipelines" className="text-ui-xs font-semibold text-primary hover:underline">Go to Pipelines</Link>} />
        : (
          <>
            <ErrorBoundary label="The region chart"><RegionChart list={list} /></ErrorBoundary>
            <Card delay={2} testId="digest-table-card">
              <DataTable columns={cols} rows={list} rowKey={(d) => d.digest_id} onRowClick={(d) => navigate(`/history/${encodeURIComponent(d.digest_id)}`)} caption="Published digests" testId="digest-table" />
            </Card>
          </>
        )}
    </div>
  );
}

function DigestDetail({ digestId }: { digestId: string }) {
  const api = useApi<Digest | null>(`/digests/${encodeURIComponent(digestId)}`);
  const d = api.data;
  return (
    <div className="space-y-4" data-testid="history-detail">
      <PageHeader eyebrow="Digest history" title={d ? d.week_label : "Digest"} icon={<HistoryIcon size={18} />} meta={api}
        why="A published weekly update, exactly as its readers saw it, with what changed against the week before."
        actions={<Link to="/history" className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-ui-xs font-semibold hover:bg-accent" data-testid="back-to-history"><ArrowLeft size={13} /> All digests</Link>} />
      {api.error && !d ? <ErrorState error={api.error} title="This digest could not load" onRetry={api.reload} />
        : api.loading && !d ? <SkeletonCard lines={8} />
        : !d ? <EmptyState title="Digest not found" message={`No digest ${digestId} is visible to this view.`} action={<Link to="/history" className="text-ui-xs font-semibold text-primary hover:underline">Back to the history</Link>} />
        : (
          <DigestView digest={d}>
            <WowPanel wow={d.wow} />
          </DigestView>
        )}
    </div>
  );
}

/** /history → the list; /history/:digestId → one digest + its week-over-week panel. */
export default function History() {
  const { digestId } = useParams();
  return digestId ? <DigestDetail key={digestId} digestId={digestId} /> : <DigestList />;
}
