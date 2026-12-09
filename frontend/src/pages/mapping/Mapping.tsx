import { motion } from "framer-motion";
import { BadgeCheck, Download, FileSpreadsheet, Search, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { Card } from "../../components/Card";
import { Column, DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { INPUT } from "../../components/Field";
import { PageHeader } from "../../components/PageHeader";
import { SkeletonCard } from "../../components/Skeleton";
import { useApi } from "../../hooks/useApi";
import type { MappingDoc, MappingRow } from "../../lib/types";

const SYSTEM_TONE: Record<string, string> = {
  "Oracle NetSuite": "hsl(var(--src-ns))",
  "Microsoft Dynamics 365 F&O": "hsl(var(--src-d365))",
  "Global MDM": "hsl(var(--muted-foreground))",
};

const SELECT = "h-8 rounded-lg border border-border bg-background/60 px-2 text-ui-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function filterRows(rows: MappingRow[], system: string, layer: string, q: string): MappingRow[] {
  const s = q.trim().toLowerCase();
  return rows.filter((r) => (!system || r.source_system === system) && (!layer || r.target_layer === layer)
    && (!s || [r.mapping_id, r.source_table, r.source_field, r.bronze_table, r.bronze_column, r.target_table, r.target_column, r.transformation, r.dq_check]
      .some((v) => String(v ?? "").toLowerCase().includes(s))));
}

function Validation({ v }: { v: MappingDoc["validated"] }) {
  if (!v) {
    return <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-ui-xs font-semibold text-muted-foreground" data-testid="validation-badge" data-state="unknown">Not validated — the warehouse was unavailable</span>;
  }
  const missing = Array.isArray(v.missing) ? v.missing : [];
  if (!missing.length) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-success/40 bg-success/10 px-2.5 py-1 text-ui-xs font-semibold text-success" data-testid="validation-badge" data-state="ok"
        title="Every target table.column was found in the live Unity Catalog tables">
        <BadgeCheck size={13} aria-hidden /> {v.checked} targets validated against Unity Catalog
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-warning/45 bg-warning/10 px-2.5 py-1 text-ui-xs font-semibold text-warning" data-testid="validation-badge" data-state="missing"
      title={`Missing in Unity Catalog: ${missing.join(", ")}`}>
      <TriangleAlert size={13} aria-hidden /> {missing.length} of {v.checked} targets missing: {missing.slice(0, 3).join(", ")}{missing.length > 3 ? "…" : ""}
    </span>
  );
}

const COLS: Column<MappingRow>[] = [
  { key: "mapping_id", header: "ID", mono: true },
  { key: "source_system", header: "Source system", render: (r) => (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-ui-xs font-semibold"><span className="h-2 w-2 rounded-full" style={{ background: SYSTEM_TONE[r.source_system] ?? "hsl(var(--muted-foreground))" }} aria-hidden />{r.source_system}</span>
  ) },
  { key: "source", header: "Source table.field", sortValue: (r) => `${r.source_table}.${r.source_field}`, render: (r) => (
    <span><span className="font-mono text-ui-xs">{r.source_table}.<b>{r.source_field}</b></span><span className="block font-mono text-ui-2xs text-muted-foreground">{r.source_type}</span></span>
  ) },
  { key: "bronze", header: "Bronze table.column", sortValue: (r) => `${r.bronze_table}.${r.bronze_column}`, render: (r) => <span className="font-mono text-ui-xs">{r.bronze_table}.{r.bronze_column}</span> },
  { key: "target_layer", header: "Layer", render: (r) => <span className="rounded bg-muted px-1.5 py-px text-ui-2xs font-bold uppercase">{r.target_layer}</span> },
  { key: "target", header: "Target table.column", sortValue: (r) => `${r.target_table}.${r.target_column}`, render: (r) => (
    <span><span className="font-mono text-ui-xs">{r.target_table}.<b>{r.target_column}</b></span><span className="block font-mono text-ui-2xs text-muted-foreground">{r.target_type}</span></span>
  ) },
  { key: "transformation", header: "Transformation rule", sortable: false, render: (r) => <span className="block min-w-[14rem] text-ui-xs">{r.transformation}</span> },
  { key: "dq_check", header: "DQ check", sortable: false, render: (r) => <span className="text-ui-xs text-muted-foreground">{r.dq_check || "—"}</span> },
];

export default function Mapping() {
  const api = useApi<MappingDoc>("/mapping");
  const [system, setSystem] = useState("");
  const [layer, setLayer] = useState("");
  const [q, setQ] = useState("");
  const doc = api.data;
  const rows = useMemo(() => (Array.isArray(doc?.rows) ? doc!.rows : []), [doc]);
  const shown = useMemo(() => filterRows(rows, system, layer, q), [rows, system, layer, q]);
  const systems = Array.isArray(doc?.systems) ? doc!.systems : [];
  const systemNames = [...new Set([...systems.map((s) => s.name), ...rows.map((r) => r.source_system)])];

  return (
    <div className="space-y-4" data-testid="mapping-page">
      <PageHeader eyebrow="Operate" title="Mapping docs" icon={<FileSpreadsheet size={18} />} meta={api}
        why="Source-to-target mapping from every NetSuite, Dynamics 365 and Global MDM field to its bronze column and its silver / gold target, with the transformation rule and the data-quality check — one document the pipeline and this page both read."
        actions={
          <>
            <a href="/api/mapping/export.csv" download data-testid="export-csv" className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-ui-xs font-semibold hover:bg-accent"><Download size={13} aria-hidden /> Export CSV</a>
            <a href="/api/mapping/export.md" download data-testid="export-md" className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-ui-xs font-semibold hover:bg-accent"><Download size={13} aria-hidden /> Export Markdown</a>
          </>
        } />
      {api.error && !doc ? <ErrorState error={api.error} title="The mapping document could not load" onRetry={api.reload} />
        : api.loading && !doc ? <SkeletonCard lines={8} />
        : !doc ? <EmptyState title="No mapping document" message="The backend returned no mapping." />
        : (
          <>
            <div className="grid gap-3 md:grid-cols-3" data-testid="system-cards">
              {systems.map((s, i) => (
                <motion.div key={s.name} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: i * 0.05 }}
                  className="glass rounded-xl p-3.5" data-testid="system-card" style={{ borderColor: `color-mix(in srgb, ${SYSTEM_TONE[s.name] ?? "hsl(var(--border))"} 45%, transparent)` }}>
                  <div className="flex items-center gap-2 text-ui-sm font-bold"><span className="h-2.5 w-2.5 rounded-full" style={{ background: SYSTEM_TONE[s.name] ?? "hsl(var(--muted-foreground))" }} aria-hidden />{s.name}</div>
                  <p className="mt-1 text-ui-xs text-muted-foreground">{s.role}</p>
                  <dl className="mt-2 space-y-1 text-ui-2xs">
                    <div className="flex gap-2"><dt className="w-20 shrink-0 font-semibold text-muted-foreground">Extraction</dt><dd>{s.extraction}</dd></div>
                    <div className="flex gap-2"><dt className="w-20 shrink-0 font-semibold text-muted-foreground">Cadence</dt><dd>{s.cadence}</dd></div>
                  </dl>
                  <div className="mt-2 flex flex-wrap gap-1">{(s.objects ?? []).map((o) => <span key={o} className="rounded border border-border bg-background/50 px-1.5 py-px font-mono text-[10.5px]">{o}</span>)}</div>
                </motion.div>
              ))}
            </div>

            <Card delay={2} testId="mapping-table-card" title="Source-to-target mapping"
              subtitle={`${shown.length} of ${rows.length} rows`}
              actions={<Validation v={doc.validated} />}>
              <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="mapping-filters">
                <label className="flex items-center gap-1.5 text-ui-2xs font-semibold text-muted-foreground">System
                  <select name="system" aria-label="Filter by source system" className={SELECT} value={system} onChange={(e) => setSystem(e.target.value)} data-testid="filter-system">
                    <option value="">All systems</option>
                    {systemNames.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-ui-2xs font-semibold text-muted-foreground">Target layer
                  <select name="layer" aria-label="Filter by target layer" className={SELECT} value={layer} onChange={(e) => setLayer(e.target.value)} data-testid="filter-layer">
                    <option value="">Silver + gold</option>
                    <option value="silver">Silver</option>
                    <option value="gold">Gold</option>
                  </select>
                </label>
                <label className="relative ml-auto inline-flex items-center">
                  <span className="sr-only">Search fields and rules</span>
                  <Search size={13} className="pointer-events-none absolute left-2 text-muted-foreground" aria-hidden />
                  <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search fields, tables, rules…" className={`${INPUT} w-64 py-1 pl-7`} data-testid="mapping-search" />
                </label>
              </div>
              <DataTable columns={COLS} rows={shown} rowKey={(r) => r.mapping_id} dense maxHeight={640} caption="Source-to-target mapping" testId="mapping-table"
                empty={<EmptyState compact title="No mapping row matches" message="Clear a filter or the search." />} />
            </Card>
          </>
        )}
    </div>
  );
}
