import { motion } from "framer-motion";
import { CalendarClock, CheckCircle2, Cpu, Database, ExternalLink, GitBranch, LoaderCircle, Play, ShieldCheck, XCircle } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Card } from "../../components/Card";
import { Column, DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { InlineError } from "../../components/Field";
import FlowDiagram, { FlowEdge, FlowNode } from "../../components/FlowDiagram";
import { ErrorState } from "../../components/ErrorState";
import { PageHeader } from "../../components/PageHeader";
import { SkeletonCard } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { usePoll } from "../../hooks/usePoll";
import { apiGet, apiPost, ApiError, errorText, isEnvelope } from "../../lib/api";
import { date, dateTime, num, seconds } from "../../lib/format";
import type { DqCheck, JobRun, JobRunTask, JobTask, PipelinesInfo } from "../../lib/types";

export const RUN_POLL_MS = 5000;
const SELECT = "h-8 rounded-lg border border-border bg-background/60 px-2 text-ui-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring";
const TERMINAL = new Set(["TERMINATED", "SKIPPED", "INTERNAL_ERROR"]);

/** The last `n` complete ISO weeks' Sundays strictly before `today` (UTC), newest first, as YYYY-MM-DD. */
export function lastSundays(n: number, today: Date = new Date()): string[] {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const back = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - back);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 7);
  }
  return out;
}

/** Topological columns for the task DAG (a task sits one column right of its deepest dependency). */
export function dagLayout(tasks: JobTask[], runTasks: JobRunTask[] = []): { nodes: FlowNode[]; edges: FlowEdge[]; width: number; height: number } {
  const byKey = new Map(tasks.map((t) => [t.task_key, t]));
  const depth = new Map<string, number>();
  const depthOf = (k: string, seen: Set<string> = new Set()): number => {
    if (depth.has(k)) return depth.get(k)!;
    if (seen.has(k)) return 0;
    seen.add(k);
    const deps = (byKey.get(k)?.depends_on ?? []).filter((x) => byKey.has(x));
    const v = deps.length ? Math.max(...deps.map((x) => depthOf(x, seen))) + 1 : 0;
    depth.set(k, v);
    return v;
  };
  tasks.forEach((t) => depthOf(t.task_key));
  const cols = new Map<number, string[]>();
  for (const t of tasks) cols.set(depth.get(t.task_key)!, [...(cols.get(depth.get(t.task_key)!) ?? []), t.task_key]);
  const W = 230, GX = 60, Hh = 96, GY = 24;
  const maxRows = Math.max(1, ...[...cols.values()].map((c) => c.length));
  const height = maxRows * Hh + (maxRows - 1) * GY + 20;
  const state = new Map(runTasks.map((t) => [t.task_key, t]));
  const nodes: FlowNode[] = tasks.map((t) => {
    const c = depth.get(t.task_key)!;
    const col = cols.get(c)!;
    const row = col.indexOf(t.task_key);
    const offset = (height - (col.length * Hh + (col.length - 1) * GY)) / 2;
    const rs = state.get(t.task_key);
    const accent = rs?.result_state === "SUCCESS" ? "hsl(var(--success))" : rs?.result_state && rs.result_state !== "SUCCESS" ? "hsl(var(--destructive))"
      : rs?.state === "RUNNING" ? "hsl(var(--info))" : "hsl(var(--db-orange))";
    return {
      id: t.task_key, x: 10 + c * (W + GX), y: offset + row * (Hh + GY), w: W, h: Hh, step: c + 1, title: t.task_key, accent,
      subtitle: t.description, icon: t.kind === "sql" ? <Database size={14} /> : <Cpu size={14} />,
      body: rs ? <div className="mt-auto"><StatusChip status={rs.result_state ?? rs.state} /></div> : <div className="mt-auto font-mono text-[10px] text-muted-foreground">{t.kind}</div>,
    };
  });
  const edges: FlowEdge[] = tasks.flatMap((t) => t.depends_on.filter((d) => byKey.has(d)).map((d) => ({ from: d, to: t.task_key, color: "hsl(var(--db-orange))", dots: 2 })));
  const width = Math.max(1, cols.size) * (W + GX) - GX + 20;
  return { nodes, edges, width, height };
}

function RunProgress({ run }: { run: JobRun }) {
  const done = TERMINAL.has(run.state);
  const ok = run.result_state === "SUCCESS";
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: "easeOut" }}
      className={`space-y-2 rounded-lg border p-3 ${done ? (ok ? "border-success/45 bg-success/8" : "border-destructive/45 bg-destructive/8") : "border-info/40 bg-info/8"}`} data-testid="run-progress" data-state={run.state}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-ui-sm font-semibold">
          {done ? (ok ? <CheckCircle2 size={15} className="text-success" /> : <XCircle size={15} className="text-destructive" />) : <LoaderCircle size={15} className="animate-spin text-info" />}
          Run {run.url ? <a href={run.url} target="_blank" rel="noreferrer" className="font-mono text-primary hover:underline">{run.run_id}</a> : <span className="font-mono">{run.run_id}</span>}
          <StatusChip status={run.state} /> {run.result_state && <StatusChip status={run.result_state} />}
        </div>
        <span className="text-ui-2xs text-muted-foreground">as of {run.as_of_week ?? "auto"} · started {dateTime(run.start_time)}</span>
      </div>
      <ol className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-4" aria-label="Task progress">
        {(run.tasks ?? []).map((t) => (
          <li key={t.task_key} className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background/50 px-2 py-1 text-ui-2xs" data-testid="run-task">
            <span className="truncate font-mono">{t.task_key}</span>
            <span className="flex items-center gap-1"><StatusChip status={t.result_state ?? t.state} />{t.duration_s !== null && <span className="font-mono text-muted-foreground">{seconds(t.duration_s)}</span>}</span>
          </li>
        ))}
      </ol>
      {done && ok && run.digest_id && (
        <p className="text-ui-xs font-semibold text-success" data-testid="digest-published">
          Digest published → <Link to="/weekly" className="underline">open Weekly Update</Link>
        </p>
      )}
    </motion.div>
  );
}

function RunNow({ onStarted }: { onStarted: () => void }) {
  const sundays = useMemo(() => lastSundays(6), []);
  const [asOf, setAsOf] = useState("auto");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [run, setRun] = useState<JobRun | null>(null);
  const toast = useToast();

  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await apiPost<{ run: JobRun }>("/pipelines/run", { as_of_week: asOf });
      setRun(res?.run ?? null);
      toast.push("info", `Weekly job started (run ${res?.run?.run_id ?? ""}).`);
      onStarted();
    } catch (e) {
      setErr(e instanceof ApiError && e.status === 409 ? `${e.detail || "A run is already active."}` : errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const poll = useCallback(async () => {
    if (!run) return;
    const body = await apiGet<unknown>(`/pipelines/runs/${run.run_id}`);
    const next = (isEnvelope(body) ? body.data : body) as JobRun | null;
    if (next && typeof next.run_id === "number") {
      setRun(next);
      if (TERMINAL.has(next.state)) onStarted();
    }
  }, [run, onStarted]);
  usePoll(poll, RUN_POLL_MS, !!run && !TERMINAL.has(run.state));

  const active = !!run && !TERMINAL.has(run.state);
  return (
    <div className="space-y-2.5" data-testid="run-now">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-ui-2xs font-semibold text-muted-foreground">As-of week
          <select name="as_of_week" aria-label="As-of week" className={SELECT} value={asOf} onChange={(e) => setAsOf(e.target.value)} data-testid="as-of-select">
            <option value="auto">auto (latest complete week)</option>
            {sundays.map((s) => <option key={s} value={s}>week ending {date(s)}</option>)}
          </select>
        </label>
        <Button variant="cta" icon={busy ? <LoaderCircle size={14} className="animate-spin" /> : <Play size={14} />} disabled={busy || active} onClick={start} data-testid="run-now-button">
          Run now
        </Button>
      </div>
      <InlineError text={err} testId="run-error" />
      {run && <RunProgress run={run} />}
    </div>
  );
}

const RUN_COLS: Column<JobRun>[] = [
  { key: "run_id", header: "Run", render: (r) => (r.url ? <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{r.run_id}<ExternalLink size={11} aria-hidden /></a> : <span className="font-mono">{r.run_id}</span>) },
  { key: "trigger", header: "Trigger", render: (r) => <StatusChip status={r.trigger} tone={r.trigger === "ONE_TIME" ? "primary" : "neutral"} label={r.trigger === "ONE_TIME" ? "run now" : r.trigger === "PERIODIC" ? "schedule" : r.trigger.toLowerCase()} /> },
  { key: "requested_by", header: "Requested by", render: (r) => <span className="text-ui-xs">{r.requested_by ?? "—"}</span> },
  { key: "as_of_week", header: "As of", render: (r) => <span className="num text-ui-xs">{r.as_of_week ?? "auto"}</span> },
  { key: "state", header: "State", render: (r) => <span className="inline-flex gap-1"><StatusChip status={r.state} />{r.result_state && <StatusChip status={r.result_state} />}</span> },
  { key: "start_time", header: "Started", render: (r) => <span className="num text-ui-xs">{dateTime(r.start_time)}</span> },
  { key: "duration_s", header: "Duration", align: "right", render: (r) => <span className="num">{seconds(r.duration_s)}</span>, sortValue: (r) => r.duration_s },
  { key: "digest_id", header: "Digest", render: (r) => (r.digest_id ? <Link to={`/history/${encodeURIComponent(r.digest_id)}`} className="font-mono text-ui-xs text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{r.digest_id}</Link> : <span className="text-muted-foreground">—</span>) },
];

const DQ_COLS: Column<DqCheck>[] = [
  { key: "check_id", header: "Check", mono: true },
  { key: "layer", header: "Layer", render: (c) => <span className="rounded bg-muted px-1.5 py-px text-ui-2xs font-bold uppercase">{c.layer}</span> },
  { key: "table_name", header: "Table", mono: true },
  { key: "rule", header: "Rule", render: (c) => <span className="block min-w-[12rem] text-ui-xs">{c.rule}</span> },
  { key: "status", header: "Status", render: (c) => <StatusChip status={c.status} /> },
  { key: "failed_rows", header: "Failed rows", align: "right", render: (c) => <span className="num">{num(c.failed_rows)}</span>, sortValue: (c) => c.failed_rows },
  { key: "detail", header: "Detail", sortable: false, render: (c) => <span className="text-ui-xs text-muted-foreground">{c.detail || "—"}</span> },
];

type TableRow = PipelinesInfo["tables"][number];
const TABLE_COLS: Column<TableRow>[] = [
  { key: "name", header: "Table", mono: true },
  { key: "layer", header: "Layer", render: (t) => <span className="rounded bg-muted px-1.5 py-px text-ui-2xs font-bold uppercase">{t.layer}</span> },
  { key: "rows", header: "Rows", align: "right", render: (t) => <span className="num">{t.rows === null ? "—" : num(t.rows)}</span>, sortValue: (t) => t.rows },
  { key: "comment", header: "Comment", sortable: false, render: (t) => <span className="text-ui-xs text-muted-foreground">{t.comment}</span> },
];

export default function Pipelines() {
  const api = useApi<PipelinesInfo>("/pipelines");
  const { permissions } = useAppState();
  const info = api.data;
  const job = info?.job;
  const latestRun = info?.runs?.[0];
  const dag = useMemo(() => dagLayout(job?.tasks ?? [], latestRun?.tasks ?? []), [job?.tasks, latestRun]);
  const reload = api.reload;

  return (
    <div className="space-y-4" data-testid="pipelines-page">
      <PageHeader eyebrow="Operate" title="Pipelines" icon={<GitBranch size={18} />} meta={api}
        why="The one serverless job behind every update: validate the extracts, build silver and gold, publish the digest. Run it now for any recent week, watch each task, and check the data-quality results it recorded." />
      {api.error && !info ? <ErrorState error={api.error} title="The pipeline status could not load" onRetry={api.reload} />
        : api.loading && !info ? <SkeletonCard lines={8} />
        : !info || !job ? <EmptyState title="No job information" message="The backend returned no pipeline description." />
        : (
          <>
            <Card delay={1} testId="job-card" icon={<CalendarClock size={16} />}
              title={job.url ? <a href={job.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline" data-testid="job-link">{job.name}<ExternalLink size={12} aria-hidden /></a> : job.name}
              subtitle={job.job_id ? `Job ${job.job_id} · ${job.compute}` : `${job.compute} · not deployed yet`}>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-ui-xs" data-testid="job-schedule">
                {job.schedule ? (
                  <>
                    <span>Schedule <span className="font-mono font-semibold">{job.schedule.cron}</span> ({job.schedule.timezone})</span>
                    <span className="text-muted-foreground">{job.schedule.description}</span>
                    <StatusChip status={job.schedule.pause_status} />
                  </>
                ) : <span className="text-muted-foreground">No schedule</span>}
              </div>
              <div className="mt-4">
                {permissions.run_job ? <RunNow onStarted={reload} /> : (
                  <p className="text-ui-xs text-muted-foreground" data-testid="run-now-hidden">Run now is available to the Division Head, RevOps and admins.</p>
                )}
              </div>
            </Card>

            <Card title="Task DAG" delay={2} testId="task-dag" subtitle={`${(job.tasks ?? []).map((t) => t.task_key).join(" → ") || "No tasks"} · states from the latest run`}>
              {dag.nodes.length ? <FlowDiagram nodes={dag.nodes} edges={dag.edges} width={dag.width} height={dag.height} />
                : <EmptyState compact title="No tasks" />}
            </Card>

            <Card title="Runs" delay={3} testId="runs-card">
              <DataTable columns={RUN_COLS} rows={info.runs ?? []} rowKey={(r) => String(r.run_id)} dense caption="Job runs" testId="runs-table"
                empty={<EmptyState compact title="No runs yet" message="The schedule is paused; start one with Run now." />} />
            </Card>

            <div className="grid gap-4 2xl:grid-cols-2">
              <Card title="Data-quality checks" icon={<ShieldCheck size={16} />} delay={4} testId="dq-checks-card">
                <DataTable columns={DQ_COLS} rows={info.dq_checks ?? []} rowKey={(c) => c.check_id} dense caption="Data-quality checks" testId="dq-table"
                  empty={<EmptyState compact title="No DQ results yet" />} />
              </Card>
              <Card title="Unity Catalog tables" icon={<Database size={16} />} delay={5} testId="uc-tables-card">
                <DataTable columns={TABLE_COLS} rows={info.tables ?? []} rowKey={(t) => t.name} dense caption="Unity Catalog tables" testId="uc-tables"
                  empty={<EmptyState compact title="No tables listed" />} />
              </Card>
            </div>
          </>
        )}
    </div>
  );
}
