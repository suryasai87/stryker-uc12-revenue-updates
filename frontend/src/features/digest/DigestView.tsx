// One digest, rendered the same way on Weekly Update and in Digest history: header, region filter, KPI tiles, the WoW
// headline, the four numbered sections, the DQ footnote and the Teams card. Rows open the channel drawer.
import { motion } from "framer-motion";
import {
  ArrowDownRight, ArrowUpRight, BadgeAlert, CalendarClock, CircleDollarSign, ExternalLink, Gavel, GitMerge, Info, MessageSquareShare,
  ShieldCheck, Store, TriangleAlert,
} from "lucide-react";
import { ReactNode, useMemo, useState } from "react";
import { RegionChip, SignedPct } from "../../components/badges";
import { Card } from "../../components/Card";
import { Column, DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { KpiTile } from "../../components/KpiTile";
import { StatusChip } from "../../components/StatusChip";
import { Button, FilterChip } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { ago, dateTime, num, signedPct, usd } from "../../lib/format";
import { REGIONS, type Digest, type DigestDq, type DigestItem, type Region, type WowChanges, type WowMove } from "../../lib/types";
import { ChannelDrawer } from "./ChannelDrawer";
import { ComplianceSection, ContractsSection, SectionHeading, TopBottomSection, ZeroNegativeSection } from "./Sections";
import { TeamsCardModal } from "./TeamsCardModal";

const TRIGGER_LABEL: Record<Digest["trigger"], string> = {
  SCHEDULE: "scheduled", APP_RUN_NOW: "run now", BACKFILL: "backfill", MANUAL: "manual", LIVE_FROM_GOLD: "live from gold",
};

/** Regions present in the digest (any section), intersected with what this view may see, in canonical order. */
export function digestRegions(d: Digest, allowed: Region[]): Region[] {
  const present = new Set<Region>();
  for (const r of REGIONS) {
    if ((d.sections?.top?.[r]?.length ?? 0) > 0 || (d.sections?.bottom?.[r]?.length ?? 0) > 0) present.add(r);
  }
  for (const it of [...(d.sections?.zero_negative ?? []), ...(d.sections?.contracts ?? []), ...(d.sections?.compliance ?? [])]) present.add(it.region);
  for (const s of d.summary?.regions ?? []) present.add(s.region);
  const allow = new Set(allowed.length ? allowed : REGIONS);
  return REGIONS.filter((r) => present.has(r) && allow.has(r));
}

function DigestHeader({ d, actions }: { d: Digest; actions?: ReactNode }) {
  return (
    <Card delay={0} testId="digest-header">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-ui-2xs font-bold uppercase tracking-[0.14em] text-primary">{d.iso_week}{d.is_current ? " · current" : ""}</div>
          <h2 className="text-ui-xl font-extrabold tracking-tight" data-testid="week-label">{d.week_label}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-muted-foreground">
            <span>Published <span className="font-medium text-foreground" title={dateTime(d.published_at)}>{dateTime(d.published_at)}</span> ({ago(d.published_at)})</span>
            <StatusChip status={d.trigger} label={TRIGGER_LABEL[d.trigger] ?? d.trigger} />
            {d.requested_by && <span>requested by <span className="font-medium text-foreground">{d.requested_by}</span></span>}
            {d.run_url ? (
              <a href={d.run_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-primary hover:underline" data-testid="run-link">
                run {d.run_id ?? ""} <ExternalLink size={11} aria-hidden />
              </a>
            ) : d.run_id ? <span className="font-mono">run {d.run_id}</span> : null}
            <span>window {d.window_start} → {d.window_end} ({d.settings?.rolling_weeks ?? 13} weeks)</span>
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {d.view_note && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-info/40 bg-info/10 px-3 py-2 text-ui-xs text-info" data-testid="view-note" role="note">
          <Info size={14} className="mt-px shrink-0" aria-hidden /> {d.view_note}
        </div>
      )}
    </Card>
  );
}

function Kpis({ d, region }: { d: Digest; region: Region | null }) {
  const s = d.summary;
  const r = region ? s.regions.find((x) => x.region === region) : undefined;
  const net = r ? r.net_usd : s.total_net_usd;
  const wow = r ? r.wow_pct : s.wow_pct;
  const week = r ? r.week_net_usd : s.week_net_usd;
  const selling = r ? r.selling_channels : s.selling_channels;
  const active = r ? r.active_channels : s.active_channels;
  const zn = r ? r.zero_count + r.negative_count : s.zero_count + s.negative_count;
  const exp = r ? r.expiring_count : s.expiring_count;
  const comp = r ? r.compliance_count : s.compliance_count;
  const scope = r ? region : "all regions";
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-8" data-testid="kpis">
      <KpiTile testId="kpi-net" label={`Net revenue · ${d.settings?.rolling_weeks ?? 13} wk`} value={net} format="usd" emphasis icon={<CircleDollarSign size={14} />}
        definition="Rolling-window net revenue: invoices minus credit memos, converted to USD, after the MDM crosswalk." hint={<span className="inline-flex items-center gap-1"><SignedPct value={wow} /> WoW</span>} />
      <KpiTile testId="kpi-week" label="As-of week net" value={week} format="usd" icon={wow !== null && wow < 0 ? <ArrowDownRight size={14} /> : <ArrowUpRight size={14} />}
        definition="Net revenue booked in the as-of ISO week only." hint={scope ?? undefined} />
      <KpiTile testId="kpi-selling" label="Selling / active" value={selling} format="num" icon={<Store size={14} />}
        definition="Channels with positive net revenue in the window, out of MDM-active channels." hint={`of ${num(active)} active`} />
      <KpiTile testId="kpi-zero" label="Zero / negative" value={zn} format="num" tone={zn > 0 ? "warning" : "default"} icon={<TriangleAlert size={14} />}
        definition="Active channels whose net revenue over the window is zero or negative." />
      <KpiTile testId="kpi-expiring" label="Expiring contracts" value={exp} format="num" tone={exp > 0 ? "warning" : "default"} icon={<CalendarClock size={14} />}
        definition={`Contracts ending within ${d.settings?.contract_horizon_days ?? 90} days, plus channels selling on an expired contract.`} />
      <KpiTile testId="kpi-compliance" label="Compliance issues" value={comp} format="num" tone={comp > 0 ? "danger" : "default"} icon={<Gavel size={14} />}
        definition="Channels with open MDM compliance cases or a legal status of UNDER_REVIEW / BLOCKED." />
      <KpiTile testId="kpi-risk" label="Revenue at risk" value={s.revenue_at_risk_usd} format="usd" tone={s.revenue_at_risk_usd > 0 ? "danger" : "default"} icon={<BadgeAlert size={14} />}
        definition="Rolling revenue through channels with open HIGH or CRITICAL compliance matters." hint="all regions" />
      <KpiTile testId="kpi-consolidated" label="Consolidated channels" value={s.consolidated_channels} format="num" icon={<GitMerge size={14} />}
        definition="Golden channels fed by more than one source record — duplicates across NetSuite and Dynamics 365 resolved by the MDM crosswalk." hint="all regions" />
    </div>
  );
}

function Headline({ wow }: { wow: WowChanges }) {
  const lines = Array.isArray(wow?.headline) ? wow.headline : [];
  if (!lines.length) return null;
  return (
    <Card title="This week in brief" icon={<MessageSquareShare size={16} />} delay={2} testId="headline"
      subtitle={wow.prev_iso_week ? `Week over week vs ${wow.prev_iso_week}` : "First digest — no previous week to compare"}>
      <ul className="grid gap-1.5 md:grid-cols-2">
        {lines.map((h, i) => (
          <motion.li key={i} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.3, ease: "easeOut", delay: i * 0.05 }}
            className="flex items-start gap-2 text-ui-sm leading-snug" data-testid="headline-item">
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden />{h}
          </motion.li>
        ))}
      </ul>
    </Card>
  );
}

type Exc = DigestDq["exceptions"][number];
const EXC_COLS: Column<Exc>[] = [
  { key: "reason", header: "Reason", render: (e) => <StatusChip status={e.reason} tone="warning" /> },
  { key: "source_system", header: "Source" },
  { key: "source_doc", header: "Doc", mono: true },
  { key: "amount_usd", header: "USD", align: "right", render: (e) => <span className="num">{usd(e.amount_usd)}</span>, sortValue: (e) => e.amount_usd },
  { key: "detail", header: "Detail", sortable: false, render: (e) => <span className="text-ui-xs text-muted-foreground">{e.detail}</span> },
];

/** DQ footnote: what the numbers exclude, and how the checks went. */
export function DqCard({ dq }: { dq: DigestDq | null | undefined }) {
  if (!dq) return null;
  return (
    <Card title="Data quality footnote" icon={<ShieldCheck size={16} />} delay={3} testId="dq-card"
      subtitle="Revenue the MDM crosswalk could not map is excluded from the rankings and listed here — never silently dropped.">
      <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1.5 text-ui-xs">
        <span>Unmapped revenue <span className="font-mono font-semibold">{usd(dq.unmapped_usd)}</span> across {num(dq.unmapped_lines)} lines</span>
        <span>Excluded lines <span className="font-mono font-semibold">{num(dq.excluded_lines)}</span></span>
        <span className="inline-flex items-center gap-1.5" data-testid="dq-checks">
          Checks <StatusChip status="PASS" label={`${dq.checks_passed} passed`} /> <StatusChip status="WARN" label={`${dq.checks_warn} warn`} />
          <StatusChip status="FAIL" tone={dq.checks_failed ? "danger" : "neutral"} label={`${dq.checks_failed} failed`} />
        </span>
      </div>
      <DataTable columns={EXC_COLS} rows={Array.isArray(dq.exceptions) ? dq.exceptions : []} rowKey={(e, i) => `${e.source_doc}-${i}`} dense caption="DQ exceptions" testId="dq-exceptions"
        empty={<EmptyState compact title="No exceptions" message="Every revenue line mapped to a golden channel with a known FX rate." />} />
    </Card>
  );
}

function MoveList({ title, moves, kind }: { title: string; moves: WowMove[]; kind: "entered" | "exited" | "moved" }) {
  return (
    <div className="min-w-0" data-testid={`wow-${kind}`}>
      <div className="mb-1 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">{title} <span className="font-mono">{moves.length}</span></div>
      {moves.length === 0 ? <p className="text-ui-2xs text-muted-foreground">None.</p> : (
        <ul className="space-y-1">
          {moves.map((m) => (
            <li key={`${m.region}-${m.golden_channel_id}`} className="flex items-center justify-between gap-2 text-ui-xs">
              <span className="min-w-0 truncate"><RegionChip region={m.region} /> <span className="font-semibold">{m.channel_name}</span></span>
              <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground">
                #{m.prev_rank ?? "–"} → #{m.rank ?? "–"} · {usd(m.net_usd)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Week-over-week changes vs the previous digest (Digest history detail). */
export function WowPanel({ wow }: { wow: WowChanges }) {
  return (
    <Card title={`Week-over-week vs ${wow.prev_iso_week ?? "—"}`} icon={<ArrowUpRight size={16} />} delay={1} testId="wow-panel"
      subtitle={wow.prev_digest_id ? `Compared with digest ${wow.prev_digest_id}` : "No previous digest to compare with."}>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <MoveList title="Entered a top list" moves={wow.top_entered ?? []} kind="entered" />
        <MoveList title="Left a top list" moves={wow.top_exited ?? []} kind="exited" />
        <MoveList title="Rank moves (≥ 3)" moves={wow.rank_moves ?? []} kind="moved" />
        <div data-testid="wow-new-watch">
          <div className="mb-1 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">New watch items <span className="font-mono">{wow.new_watch?.length ?? 0}</span></div>
          <ul className="space-y-1">{(wow.new_watch ?? []).map((w) => (
            <li key={w.item_key} className="flex flex-wrap items-center gap-1.5 text-ui-xs"><StatusChip status={w.flag ?? w.section} /> <span className="font-semibold">{w.channel_name}</span> <span className="text-muted-foreground">{w.region}</span></li>
          ))}{!(wow.new_watch ?? []).length && <li className="text-ui-2xs text-muted-foreground">None.</li>}</ul>
        </div>
        <div data-testid="wow-resolved-watch">
          <div className="mb-1 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Resolved watch items <span className="font-mono">{wow.resolved_watch?.length ?? 0}</span></div>
          <ul className="space-y-1">{(wow.resolved_watch ?? []).map((w) => (
            <li key={w.item_key} className="flex flex-wrap items-center gap-1.5 text-ui-xs"><StatusChip status="RESOLVED" /> <span className="font-semibold">{w.channel_name}</span> <span className="text-muted-foreground">{w.region} · {w.flag ?? w.section}</span></li>
          ))}{!(wow.resolved_watch ?? []).length && <li className="text-ui-2xs text-muted-foreground">None.</li>}</ul>
        </div>
      </div>
    </Card>
  );
}

/** The shared digest rendering. */
export function DigestView({ digest: d, headerActions, children }: { digest: Digest; headerActions?: ReactNode; children?: ReactNode }) {
  const { permissions } = useAppState();
  const regions = useMemo(() => digestRegions(d, permissions.regions), [d, permissions.regions]);
  const [region, setRegion] = useState<Region | null>(null);
  const [drawer, setDrawer] = useState<{ channelId: string; name: string; item: DigestItem | null } | null>(null);
  const [teamsOpen, setTeamsOpen] = useState(false);
  const shown = region && regions.includes(region) ? [region] : regions;
  const inScope = (it: DigestItem) => shown.includes(it.region);
  const open = (it: DigestItem) => setDrawer({ channelId: it.golden_channel_id, name: it.channel_name, item: it });
  const ids = Array.isArray(d.outbox_message_ids) ? d.outbox_message_ids : [];
  const topN = d.settings?.top_n ?? 10;
  const bottomN = d.settings?.bottom_n ?? 10;
  const horizon = d.settings?.contract_horizon_days ?? 90;
  const zero = (d.sections?.zero_negative ?? []).filter(inScope);
  const contracts = (d.sections?.contracts ?? []).filter(inScope);
  const compliance = (d.sections?.compliance ?? []).filter(inScope);

  return (
    <div className="space-y-5" data-testid="digest-view" data-digest={d.digest_id}>
      <DigestHeader d={d} actions={
        <>
          {headerActions}
          <Button variant="secondary" icon={<MessageSquareShare size={14} />} onClick={() => setTeamsOpen(true)} disabled={!ids.length} data-testid="view-teams-card"
            title={ids.length ? "Show the Adaptive Card posted to Teams" : "This digest produced no outbox messages"}>
            View Teams card
          </Button>
        </>
      } />

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by region" data-testid="region-filter">
        <span className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Region</span>
        <FilterChip active={region === null} onClick={() => setRegion(null)}>All</FilterChip>
        {regions.map((r) => (
          <FilterChip key={r} active={region === r} onClick={() => setRegion((x) => (x === r ? null : r))}>{r}</FilterChip>
        ))}
      </div>

      <Kpis d={d} region={region && regions.includes(region) ? region : null} />
      <Headline wow={d.wow} />
      {children}

      <SectionHeading n={1} testId="heading-top-bottom" title={`Top ${topN} and Bottom ${bottomN} per region`}
        subtitle={`By rolling ${d.settings?.rolling_weeks ?? 13}-week net revenue (USD). Bottom = the lowest positive sellers not already in the region's top ${topN}.`} />
      {shown.length ? (
        <TopBottomSection regions={shown} top={d.sections?.top ?? {}} bottom={d.sections?.bottom ?? {}} topN={topN} bottomN={bottomN} onOpen={open} />
      ) : <EmptyState title="No region in this view" message="This view has no region assigned — ask an admin for a role." />}

      <SectionHeading n={2} testId="heading-zero-negative" title="Active channels with zero or negative sales"
        subtitle={<>MDM lifecycle ACTIVE, net ≤ 0 over the window. <span className="font-mono">{zero.length}</span> in view.</>} />
      <ZeroNegativeSection rows={zero} onOpen={open} />

      <SectionHeading n={3} testId="heading-contracts" title={`Expiring contracts ≤ ${horizon} days`}
        subtitle="ACTIVE / IN_RENEWAL contracts ending inside the horizon, and channels still invoicing on an expired contract (red)." />
      <ContractsSection rows={contracts} horizon={horizon} onOpen={open} />

      <SectionHeading n={4} testId="heading-compliance" title="Legal & compliance"
        subtitle={permissions.see_compliance_details ? "Open MDM compliance cases, legal reviews and blocks the invoicing ERP never received."
          : "Case details are restricted to Compliance for this view; the channel, severity and revenue at risk are shown."} />
      <ComplianceSection rows={compliance} onOpen={open} />

      <DqCard dq={d.dq} />

      <p className="text-ui-2xs text-muted-foreground" data-testid="digest-footnote">
        Totals {signedPct(d.summary?.wow_pct)} WoW · {num(d.summary?.consolidated_channels)} channels consolidated across ERPs · amounts in USD at the MDM FX rate of the invoice date.
      </p>

      <ChannelDrawer target={drawer} digestId={d.digest_id} onClose={() => setDrawer(null)} />
      <TeamsCardModal open={teamsOpen} onClose={() => setTeamsOpen(false)} ids={ids} />
    </div>
  );
}

