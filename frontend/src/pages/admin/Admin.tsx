import { Activity, KeyRound, RotateCcw, ShieldCheck, UserMinus, UserPlus } from "lucide-react";
import { FormEvent, useState } from "react";
import { Card } from "../../components/Card";
import { Column, DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Field, InlineError, INPUT } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { PageHeader } from "../../components/PageHeader";
import { Skeleton, SkeletonCard } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import { roleLabel, useAppState } from "../../context/AppState";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { apiPost, errorText } from "../../lib/api";
import { dateTime, num } from "../../lib/format";
import { REGIONS, type AccessAudit, type Health, type Region, type Role, type RoleGrant } from "../../lib/types";

export const REASON_MIN = 5;
const ROLES: Role[] = ["ADMIN", "DIVISION_HEAD", "REGIONAL_LEAD", "COMPLIANCE", "REVOPS", "VIEWER"];
const SELECT = `${INPUT} h-9`;

function HealthCard() {
  const h = useApi<Health>("/health");
  const d = h.data;
  const row = (label: string, ok: boolean | null, detail: string) => (
    <li className="flex items-center justify-between gap-3 py-1.5 text-ui-xs" key={label}>
      <span className="font-semibold">{label}</span>
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-muted-foreground">{detail}</span>
        {ok === null ? <StatusChip status="N/A" tone="neutral" /> : <StatusChip status={ok ? "OK" : "DOWN"} tone={ok ? "success" : "danger"} />}
      </span>
    </li>
  );
  return (
    <Card title="Health" icon={<Activity size={16} />} delay={3} testId="health-card"
      actions={d ? <StatusChip status={d.status.toUpperCase()} tone={d.status === "ok" ? "success" : "warning"} /> : undefined}>
      {h.error && !d ? <ErrorState compact error={h.error} title="Health could not load" onRetry={h.reload} />
        : !d ? <Skeleton className="h-28" />
        : (
          <ul className="divide-y divide-border/60">
            {row("Lakebase", d.lakebase.ok, d.lakebase.ok ? `${d.lakebase.schema} · ${d.lakebase.latency_ms ?? "—"} ms · migrations ${d.lakebase.migrations}` : d.lakebase.error ?? "unavailable")}
            {row("SQL warehouse", d.warehouse.ok, d.warehouse.ok ? `${d.warehouse.latency_ms ?? "—"} ms` : d.warehouse.error ?? "unavailable")}
            {row("Genie space", d.genie.configured, d.genie.space_id ?? "not configured")}
            {row("Weekly job", d.job.configured, d.job.job_id ? `job ${d.job.job_id}` : "not configured")}
            {row("LLM endpoint", null, d.llm.endpoint)}
            <li className="pt-1.5 text-ui-2xs text-muted-foreground">{d.app_name} · v{d.version}</li>
          </ul>
        )}
    </Card>
  );
}

function GrantForm({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("VIEWER");
  const [region, setRegion] = useState<Region>("Americas");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const valid = /.+@.+\..+/.test(email.trim()) && reason.trim().length >= REASON_MIN;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setErr(null);
    try {
      await apiPost("/admin/grants", { email: email.trim(), role, ...(role === "REGIONAL_LEAD" ? { region } : {}), reason: reason.trim() });
      toast.push("success", `Granted ${roleLabel(role, role === "REGIONAL_LEAD" ? region : null)} to ${email.trim()}.`);
      setEmail("");
      setReason("");
      onDone();
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Grant a role" icon={<UserPlus size={16} />} delay={2} testId="grant-form">
      <form onSubmit={submit} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Email" required>{(id) => <input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} placeholder="name@company.com" data-testid="grant-email" />}</Field>
          <Field label="Role" required>{(id) => (
            <select id={id} name="role" value={role} onChange={(e) => setRole(e.target.value as Role)} className={SELECT} data-testid="grant-role">
              {ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
            </select>
          )}</Field>
          {role === "REGIONAL_LEAD" && (
            <Field label="Region" required>{(id) => (
              <select id={id} name="region" value={region} onChange={(e) => setRegion(e.target.value as Region)} className={SELECT} data-testid="grant-region">
                {REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            )}</Field>
          )}
        </div>
        <Field label="Reason" required hint={`At least ${REASON_MIN} characters — every grant is audited.`}>{(id) => (
          <input id={id} value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} data-testid="grant-reason" />
        )}</Field>
        <InlineError text={err} testId="grant-error" />
        <div className="flex justify-end"><Button type="submit" variant="primary" disabled={busy || !valid} data-testid="grant-submit">{busy ? "Granting…" : "Grant role"}</Button></div>
      </form>
    </Card>
  );
}

function RevokeDialog({ grant, onClose, onDone }: { grant: RoleGrant; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const ok = reason.trim().length >= REASON_MIN;
  const revoke = async () => {
    setBusy(true);
    setErr(null);
    try {
      await apiPost("/admin/grants/revoke", { email: grant.email, role: grant.role, reason: reason.trim() });
      toast.push("success", `Revoked ${roleLabel(grant.role, grant.region)} from ${grant.email}.`);
      onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} testId="revoke-dialog" title={`Revoke ${roleLabel(grant.role, grant.region)}`} subtitle={grant.email}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" onClick={revoke} disabled={busy || !ok} data-testid="revoke-confirm">{busy ? "Revoking…" : "Revoke"}</Button></>}>
      <div className="space-y-3">
        <Field label="Reason" required hint={`At least ${REASON_MIN} characters — recorded in the access audit.`}>{(id) => (
          <textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} data-testid="revoke-reason" />
        )}</Field>
        <InlineError text={err} testId="revoke-error" />
      </div>
    </Modal>
  );
}

function ResetTriage() {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await apiPost<{ reset: number }>("/admin/reset-triage", { reason: reason.trim() });
      setDone(res?.reset ?? 0);
      setOpen(false);
      setReason("");
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Reset triage (demo)" icon={<RotateCcw size={16} />} delay={4} testId="reset-triage"
      subtitle="Puts every watch item back to NEW so a demo can be run again. The reset is audited.">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" icon={<RotateCcw size={13} />} onClick={() => { setOpen(true); setErr(null); }} data-testid="reset-open">Reset triage…</Button>
        {done !== null && <span className="text-ui-xs font-semibold text-success" data-testid="reset-done">{num(done)} watch items reset to NEW.</span>}
      </div>
      <Modal open={open} onClose={() => setOpen(false)} testId="reset-dialog" title="Reset all triage to NEW?" subtitle="Demo only — events stay in the history."
        footer={<><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" onClick={run} disabled={busy || reason.trim().length < REASON_MIN} data-testid="reset-confirm">{busy ? "Resetting…" : "Reset triage"}</Button></>}>
        <div className="space-y-3">
          <Field label="Reason" required hint={`At least ${REASON_MIN} characters.`}>{(id) => (
            <textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} data-testid="reset-reason" />
          )}</Field>
          <InlineError text={err} testId="reset-error" />
        </div>
      </Modal>
    </Card>
  );
}

const AUDIT_COLS: Column<AccessAudit>[] = [
  { key: "at", header: "When", render: (a) => <span className="num whitespace-nowrap text-ui-xs">{dateTime(a.at)}</span> },
  { key: "actor", header: "Actor", render: (a) => <span className="text-ui-xs">{a.actor}</span> },
  { key: "action", header: "Action", render: (a) => <StatusChip status={a.action} /> },
  { key: "target_email", header: "User", render: (a) => <span className="text-ui-xs">{a.target_email}</span> },
  { key: "role", header: "Role", render: (a) => <span className="text-ui-xs">{roleLabel(a.role, a.region)}</span> },
  { key: "reason", header: "Reason", sortable: false, render: (a) => <span className="text-ui-xs">“{a.reason}”</span> },
];

export default function Admin() {
  const { permissions, me, meLoading } = useAppState();
  const allowed = permissions.admin;
  const [tick, setTick] = useState(0);
  const grants = useApi<RoleGrant[]>(allowed ? "/admin/grants" : null, [tick]);
  const audit = useApi<AccessAudit[]>(allowed ? "/admin/audit" : null, [tick]);
  const [revoke, setRevoke] = useState<RoleGrant | null>(null);
  const refresh = () => setTick((t) => t + 1);

  if (!allowed) {
    return (
      <div data-testid="admin-page">
        <PageHeader eyebrow="Operate" title="Admin" icon={<ShieldCheck size={18} />} why="Role grants, the access audit, health and demo controls." meta={null} />
        {meLoading && !me ? <SkeletonCard lines={4} /> : (
          <EmptyState icon={<KeyRound size={22} />} title="Admins only" message="This page needs the ADMIN role. Ask an admin to grant it — or, if you are one, switch View as back to “Me (real roles)”." />
        )}
      </div>
    );
  }

  const rows = Array.isArray(grants.data) ? grants.data : [];
  const cols: Column<RoleGrant>[] = [
    { key: "email", header: "User", render: (g) => <span className="text-ui-xs font-semibold">{g.email}</span> },
    { key: "role", header: "Role", render: (g) => (
      <span className="inline-flex items-center gap-1.5 text-ui-xs">{roleLabel(g.role, g.region)}
        {g.bootstrap && <span className="rounded border border-warning/45 bg-warning/10 px-1 text-[10px] font-bold text-warning" title="Bootstrap admin from the deployment (BOOTSTRAP_ADMINS)" data-testid="bootstrap-badge">bootstrap</span>}
      </span>
    ) },
    { key: "granted_by", header: "Granted by", render: (g) => <span className="text-ui-xs">{g.granted_by}</span> },
    { key: "granted_at", header: "Granted", render: (g) => <span className="num text-ui-xs">{dateTime(g.granted_at)}</span> },
    { key: "revoke", header: <span className="sr-only">Revoke</span>, sortable: false, render: (g) => (
      <Button size="sm" variant="ghost" icon={<UserMinus size={12} />} onClick={() => setRevoke(g)} data-testid={`revoke-${g.email}-${g.role}`} aria-label={`Revoke ${g.role} from ${g.email}`}>Revoke</Button>
    ) },
  ];

  return (
    <div className="space-y-4" data-testid="admin-page">
      <PageHeader eyebrow="Operate" title="Admin" icon={<ShieldCheck size={18} />} meta={grants}
        why="Who may see and do what: role grants (the last admin cannot be revoked), the access audit of every grant and revoke, the platform health and demo controls." />
      <Card title="Role grants" icon={<KeyRound size={16} />} delay={1} testId="grants-card" subtitle="Bootstrap admins come from the deployment; everyone else without a grant is a Viewer.">
        {grants.error && !rows.length ? <ErrorState compact error={grants.error} title="The grants could not load" onRetry={grants.reload} />
          : grants.loading && !rows.length ? <Skeleton className="h-32" />
          : <DataTable columns={cols} rows={rows} rowKey={(g) => `${g.email}:${g.role}:${g.region ?? ""}`} dense caption="Role grants" testId="grants-table"
              empty={<EmptyState compact title="No grants" />} />}
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <GrantForm onDone={refresh} />
        <HealthCard />
      </div>
      <Card title="Access audit" icon={<ShieldCheck size={16} />} delay={3} testId="audit-card">
        {audit.error && !audit.data ? <ErrorState compact error={audit.error} title="The audit could not load" onRetry={audit.reload} />
          : <DataTable columns={AUDIT_COLS} rows={Array.isArray(audit.data) ? audit.data : []} rowKey={(a) => a.audit_id} dense maxHeight={360} caption="Access audit" testId="audit-table"
              initialSort={{ key: "at", dir: "desc" }} empty={<EmptyState compact title="No grants or revokes yet" />} />}
      </Card>
      <ResetTriage />
      {revoke && <RevokeDialog grant={revoke} onClose={() => setRevoke(null)} onDone={() => { setRevoke(null); refresh(); }} />}
    </div>
  );
}
