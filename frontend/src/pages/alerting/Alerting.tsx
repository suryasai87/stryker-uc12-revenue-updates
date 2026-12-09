import { BellRing, History, Layers3, Mail, Pencil, Send, SlidersHorizontal, Waypoints } from "lucide-react";
import { useState } from "react";
import { AdaptiveCardView, TeamsFrame } from "../../components/AdaptiveCardView";
import { Card } from "../../components/Card";
import { Column, DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Field, InlineError, INPUT } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { PageHeader } from "../../components/PageHeader";
import { SkeletonCard } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { apiPut, errorText } from "../../lib/api";
import { dateTime, num } from "../../lib/format";
import type { AlertingInfo, AlertRule, DigestSetting, RuleChange, Severity } from "../../lib/types";
import { Outbox } from "./Outbox";

export const REASON_MIN = 5;
const SEVERITIES: Severity[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];
const SELECT = `${INPUT} h-9`;

function fmtValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "object") {
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return String(v);
}

function AdapterCard({ name, icon, a }: { name: string; icon: React.ReactNode; a: AlertingInfo["adapters"]["teams"] }) {
  const live = a.mode === "LIVE";
  return (
    <div className={`glass rounded-xl p-3.5 ${live ? "border-success/40" : "border-warning/40"}`} data-testid={`adapter-${name.toLowerCase()}`} data-mode={a.mode}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-ui-sm font-bold">{icon}{name}</span>
        <StatusChip status={a.mode} tone={live ? "success" : "warning"} />
      </div>
      <div className="mt-1 text-ui-xs">Target <span className="font-semibold">{a.target || "—"}</span></div>
      <p className="mt-1 text-ui-2xs text-muted-foreground">
        {live ? "Configured — messages are delivered." : `No ${name === "Teams" ? "webhook" : "SMTP server"} configured — messages are recorded in the outbox as SIMULATED, nothing leaves the platform.`}
      </p>
    </div>
  );
}

function RuleDialog({ rule, onClose, onSaved }: { rule: AlertRule; onClose: () => void; onSaved: (r: AlertRule) => void }) {
  const [enabled, setEnabled] = useState(rule.enabled);
  const [threshold, setThreshold] = useState(rule.threshold_value === null ? "" : String(rule.threshold_value));
  const [severity, setSeverity] = useState<Severity>(rule.severity);
  const [sla, setSla] = useState(String(rule.ack_sla_hours));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const reasonOk = reason.trim().length >= REASON_MIN;
  const save = async () => {
    setTouched(true);
    if (!reasonOk) return;
    setBusy(true);
    setErr(null);
    const body: Record<string, unknown> = { reason: reason.trim(), expected_version: rule.version };
    if (enabled !== rule.enabled) body.enabled = enabled;
    if (severity !== rule.severity) body.severity = severity;
    const t = threshold.trim() === "" ? null : Number(threshold);
    if (t !== rule.threshold_value) body.threshold_value = t;
    const s = Number(sla);
    if (Number.isFinite(s) && s !== rule.ack_sla_hours) body.ack_sla_hours = s;
    try {
      const res = await apiPut<{ rule: AlertRule }>(`/alerting/rules/${encodeURIComponent(rule.rule_id)}`, body);
      onSaved(res?.rule ?? rule);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} testId="rule-dialog" title={`Edit rule · ${rule.name}`} subtitle={`${rule.rule_id} · version ${rule.version} · changes are audited with your reason`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save} disabled={busy} data-testid="rule-save">{busy ? "Saving…" : "Save rule"}</Button></>}>
      <div className="space-y-3">
        <label className="flex items-center gap-2 text-ui-sm font-semibold">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="h-4 w-4 accent-[hsl(var(--primary))]" data-testid="rule-enabled" />
          Enabled
        </label>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={`Threshold${rule.threshold_unit ? ` (${rule.threshold_unit})` : ""}`}>{(id) => (
            <input id={id} type="number" value={threshold} onChange={(e) => setThreshold(e.target.value)} className={INPUT} data-testid="rule-threshold" />
          )}</Field>
          <Field label="Severity">{(id) => (
            <select id={id} name="severity" value={severity} onChange={(e) => setSeverity(e.target.value as Severity)} className={SELECT} data-testid="rule-severity">
              {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          )}</Field>
          <Field label="Ack SLA (hours)">{(id) => (
            <input id={id} type="number" min={1} value={sla} onChange={(e) => setSla(e.target.value)} className={INPUT} data-testid="rule-sla" />
          )}</Field>
        </div>
        <Field label="Reason" required hint={`At least ${REASON_MIN} characters — recorded in the change history.`}
          error={touched && !reasonOk ? `A reason of at least ${REASON_MIN} characters is required.` : undefined}>{(id) => (
          <textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} data-testid="rule-reason" />
        )}</Field>
        <InlineError text={err} testId="rule-error" />
      </div>
    </Modal>
  );
}

function SettingDialog({ setting, onClose, onSaved }: { setting: DigestSetting; onClose: () => void; onSaved: (s: DigestSetting) => void }) {
  const [value, setValue] = useState(String(setting.value));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const n = Number(value);
  const inRange = Number.isFinite(n) && n >= setting.min_value && n <= setting.max_value;
  const reasonOk = reason.trim().length >= REASON_MIN;
  const save = async () => {
    setTouched(true);
    if (!reasonOk || !inRange) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await apiPut<{ setting: DigestSetting }>(`/alerting/settings/${encodeURIComponent(setting.key)}`, { value: n, reason: reason.trim(), expected_version: setting.version });
      onSaved(res?.setting ?? setting);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} testId="setting-dialog" title={`Edit setting · ${setting.key}`} subtitle={`${setting.description} · version ${setting.version}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save} disabled={busy} data-testid="setting-save">{busy ? "Saving…" : "Save setting"}</Button></>}>
      <div className="space-y-3">
        <Field label={`Value (${setting.unit})`} hint={`Between ${setting.min_value} and ${setting.max_value}. Takes effect with the next digest.`}
          error={touched && !inRange ? `Enter a value between ${setting.min_value} and ${setting.max_value}.` : undefined}>{(id) => (
          <input id={id} type="number" min={setting.min_value} max={setting.max_value} value={value} onChange={(e) => setValue(e.target.value)} className={INPUT} data-testid="setting-value" />
        )}</Field>
        <Field label="Reason" required error={touched && !reasonOk ? `A reason of at least ${REASON_MIN} characters is required.` : undefined}>{(id) => (
          <textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} data-testid="setting-reason" />
        )}</Field>
        <InlineError text={err} testId="setting-error" />
      </div>
    </Modal>
  );
}

const HISTORY_COLS: Column<RuleChange>[] = [
  { key: "at", header: "When", render: (c) => <span className="num whitespace-nowrap text-ui-xs">{dateTime(c.at)}</span> },
  { key: "actor", header: "Who", render: (c) => <span className="text-ui-xs">{c.actor}</span> },
  { key: "target", header: "What", render: (c) => <span className="text-ui-xs"><StatusChip status={c.target} tone="neutral" /> <span className="font-mono">{c.key}</span></span> },
  { key: "change", header: "Change", sortable: false, render: (c) => <span className="font-mono text-ui-2xs"><span className="text-muted-foreground line-through">{fmtValue(c.old_value)}</span> → {fmtValue(c.new_value)}</span> },
  { key: "reason", header: "Reason", sortable: false, render: (c) => <span className="text-ui-xs">“{c.reason}”</span> },
];

function ChangeHistory({ tick }: { tick: number }) {
  const api = useApi<RuleChange[]>("/alerting/history", [tick]);
  const rows = Array.isArray(api.data) ? api.data : [];
  return (
    <Card title="Change history" icon={<History size={16} />} delay={5} testId="change-history" subtitle="Every rule and setting change, with who made it and why.">
      {api.error && !rows.length ? <ErrorState compact error={api.error} title="The change history could not load" onRetry={api.reload} /> : (
        <DataTable columns={HISTORY_COLS} rows={rows} rowKey={(c) => c.change_id} dense maxHeight={320} caption="Rule and setting changes" testId="history-table"
          initialSort={{ key: "at", dir: "desc" }} empty={<EmptyState compact title="No changes yet" />} />
      )}
    </Card>
  );
}

export default function Alerting() {
  const api = useApi<AlertingInfo>("/alerting");
  const { permissions } = useAppState();
  const toast = useToast();
  const [editRule, setEditRule] = useState<AlertRule | null>(null);
  const [editSetting, setEditSetting] = useState<DigestSetting | null>(null);
  const [tick, setTick] = useState(0);
  const info = api.data;
  const canEdit = permissions.edit_rules;

  const ruleCols: Column<AlertRule>[] = [
    { key: "name", header: "Rule", render: (r) => <span><span className="font-semibold">{r.name}</span><span className="block text-ui-2xs text-muted-foreground">{r.description}</span></span> },
    { key: "section", header: "Section", render: (r) => <span className="font-mono text-ui-2xs">{r.section}</span> },
    { key: "enabled", header: "On", render: (r) => <StatusChip status={r.enabled ? "ON" : "OFF"} tone={r.enabled ? "success" : "neutral"} label={r.enabled ? "on" : "off"} /> },
    { key: "severity", header: "Severity", render: (r) => <StatusChip status={r.severity} /> },
    { key: "threshold_value", header: "Threshold", align: "right", render: (r) => <span className="num">{r.threshold_value === null ? "—" : `${num(r.threshold_value)} ${r.threshold_unit ?? ""}`}</span>, sortValue: (r) => r.threshold_value },
    { key: "ack_sla_hours", header: "Ack SLA", align: "right", render: (r) => <span className="num">{r.ack_sla_hours} h</span>, sortValue: (r) => r.ack_sla_hours },
    { key: "channels", header: "Delivers to", sortable: false, render: (r) => <span className="flex flex-wrap gap-1">{r.channels.map((c) => <span key={c} className="rounded border border-border px-1 font-mono text-[10px]">{c}</span>)}</span> },
    { key: "escalation_path", header: "Escalation", sortable: false, render: (r) => <span className="text-ui-2xs text-muted-foreground">{r.escalation_path.join(" → ")}</span> },
    { key: "version", header: "Ver.", align: "right", render: (r) => <span className="num" title={r.updated_by ? `${r.updated_by} · ${dateTime(r.updated_at)}` : undefined}>v{r.version}</span> },
    ...(canEdit ? [{ key: "edit", header: <span className="sr-only">Edit</span>, sortable: false, render: (r: AlertRule) => (
      <Button size="sm" variant="ghost" icon={<Pencil size={12} />} onClick={(e) => { e.stopPropagation(); setEditRule(r); }} data-testid={`edit-rule-${r.rule_id}`} aria-label={`Edit ${r.name}`}>Edit</Button>
    ) } as Column<AlertRule>] : []),
  ];

  return (
    <div className="space-y-4" data-testid="alerting-page">
      <PageHeader eyebrow="Operate" title="Alerting & Teams" icon={<BellRing size={18} />} meta={api}
        why="How the weekly update reaches people: the Teams and email adapters, the rules that raise watch items with SLAs and escalation, the digest settings, and every card the app has sent — or simulated." />
      {api.error && !info ? <ErrorState error={api.error} title="The alerting configuration could not load" onRetry={api.reload} />
        : api.loading && !info ? <SkeletonCard lines={8} />
        : !info ? <EmptyState title="No alerting configuration" />
        : (
          <>
            <div className="grid gap-3 md:grid-cols-2" data-testid="adapters">
              <AdapterCard name="Teams" icon={<Send size={15} className="text-teams" />} a={info.adapters.teams} />
              <AdapterCard name="Email" icon={<Mail size={15} className="text-info" />} a={info.adapters.email} />
            </div>

            <Card title="Alert rules" icon={<SlidersHorizontal size={16} />} delay={1} testId="rules-card"
              subtitle={canEdit ? "Edits need a reason and are checked against the rule's version (a concurrent edit returns 409)." : "Read-only for this view — the Division Head and admins edit rules."}>
              <DataTable columns={ruleCols} rows={info.rules ?? []} rowKey={(r) => r.rule_id} dense caption="Alert rules" testId="rules-table"
                empty={<EmptyState compact title="No rules" />} />
            </Card>

            <div className="grid gap-4 xl:grid-cols-2">
              <Card title="Digest settings" icon={<Layers3 size={16} />} delay={2} testId="settings-card">
                <ul className="divide-y divide-border/60">
                  {(info.settings ?? []).map((s) => (
                    <li key={s.key} className="flex items-center justify-between gap-3 py-2" data-testid="setting-row" data-key={s.key}>
                      <div className="min-w-0">
                        <div className="font-mono text-ui-xs font-semibold">{s.key}</div>
                        <div className="text-ui-2xs text-muted-foreground">{s.description} · range {s.min_value}–{s.max_value}{s.updated_by ? ` · ${s.updated_by}` : ""}</div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="num text-ui-md font-semibold">{s.value} <span className="text-ui-2xs font-normal text-muted-foreground">{s.unit}</span></span>
                        {canEdit && <Button size="sm" variant="ghost" icon={<Pencil size={12} />} onClick={() => setEditSetting(s)} data-testid={`edit-setting-${s.key}`} aria-label={`Edit ${s.key}`}>Edit</Button>}
                      </div>
                    </li>
                  ))}
                  {!(info.settings ?? []).length && <li className="py-2 text-ui-xs text-muted-foreground">No settings.</li>}
                </ul>
              </Card>

              <Card title="Escalation matrix" icon={<Waypoints size={16} />} delay={3} testId="escalation-matrix">
                <ol className="space-y-2">
                  {(info.escalation_matrix ?? []).map((e) => (
                    <li key={e.level} className="flex items-start gap-2.5">
                      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-destructive/15 font-mono text-ui-2xs font-bold text-destructive">{e.level}</span>
                      <div><div className="text-ui-sm font-semibold">{e.target}</div><div className="text-ui-2xs text-muted-foreground">{e.when}</div></div>
                    </li>
                  ))}
                </ol>
              </Card>
            </div>

            <Card title={`Teams card schema · Adaptive Card ${info.card_schema?.version ?? ""}`} icon={<Send size={16} />} delay={4} testId="card-schema">
              <div className="grid gap-4 lg:grid-cols-2">
                <ul className="space-y-1.5">
                  {(info.card_schema?.elements ?? []).map((el, i) => (
                    <li key={`${el.type}-${i}`} className="flex gap-2 text-ui-xs"><span className="w-24 shrink-0 font-mono font-semibold">{el.type}</span><span className="text-muted-foreground">{el.purpose}</span></li>
                  ))}
                </ul>
                {info.card_schema?.sample ? (
                  <TeamsFrame target={info.adapters.teams.target} at={null}><AdaptiveCardView card={info.card_schema.sample} /></TeamsFrame>
                ) : <EmptyState compact title="No sample card" message="Open a WEEKLY_DIGEST message in the outbox below to see a real one." />}
              </div>
            </Card>

            <ChangeHistory tick={tick} />
            <Outbox />
          </>
        )}

      {editRule && (
        <RuleDialog rule={editRule} onClose={() => setEditRule(null)}
          onSaved={(r) => { setEditRule(null); setTick((t) => t + 1); api.reload(); toast.push("success", `Rule ${r.name} saved (v${r.version}).`); }} />
      )}
      {editSetting && (
        <SettingDialog setting={editSetting} onClose={() => setEditSetting(null)}
          onSaved={(s) => { setEditSetting(null); setTick((t) => t + 1); api.reload(); toast.push("success", `Setting ${s.key} = ${s.value} saved.`); }} />
      )}
    </div>
  );
}
