// Teams outbox: every card, email and alert the app produced (newest first), with the message rendered the way
// Teams / an inbox would show it, the raw payload on demand and an admin-only Resend.
import { Braces, Mail, RotateCw, Send } from "lucide-react";
import { useState } from "react";
import { AdaptiveCardView, TeamsFrame } from "../../components/AdaptiveCardView";
import { Card } from "../../components/Card";
import { Column, DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { InlineError } from "../../components/Field";
import { Skeleton } from "../../components/Skeleton";
import { SourcePill } from "../../components/SourcePill";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { apiPost, errorText, withQuery } from "../../lib/api";
import { dateTime } from "../../lib/format";
import type { OutboxMessage } from "../../lib/types";

const SELECT = "h-8 rounded-lg border border-border bg-background/60 px-2 text-ui-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring";
const STATUS_TONE: Record<string, "warning" | "success" | "danger" | "info"> = { SIMULATED: "warning", SENT: "success", FAILED: "danger", PENDING: "info" };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function EmailPreview({ m }: { m: OutboxMessage }) {
  const p = isObj(m.payload) ? m.payload : {};
  const to = Array.isArray(p.to) ? p.to.map(String).join(", ") : typeof p.to === "string" ? p.to : m.target;
  const subject = typeof p.subject === "string" ? p.subject : m.subject;
  const text = typeof p.text === "string" ? p.text : "";
  return (
    <div className="teams-frame rounded-lg p-3" data-testid="email-preview">
      <div className="teams-card p-3.5 text-[13px]">
        <div className="space-y-0.5 border-b pb-2" style={{ borderColor: "#e0e0e0" }}>
          <div><span className="inline-block w-16 font-semibold" style={{ color: "#616161" }}>To</span><span data-testid="email-to">{to}</span></div>
          <div><span className="inline-block w-16 font-semibold" style={{ color: "#616161" }}>Subject</span><span className="font-semibold" data-testid="email-subject">{subject}</span></div>
        </div>
        <pre className="mt-2 whitespace-pre-wrap font-sans text-[13px] leading-relaxed" data-testid="email-text">{text || "(no plain-text body)"}</pre>
      </div>
    </div>
  );
}

function MessageDetail({ id }: { id: string }) {
  const api = useApi<OutboxMessage>(`/outbox/${encodeURIComponent(id)}`);
  const { permissions } = useAppState();
  const [raw, setRaw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [resent, setResent] = useState<OutboxMessage | null>(null);
  const toast = useToast();
  const m = resent ?? api.data;
  if (api.error && !m) return <ErrorState compact error={api.error} title="This message could not load" onRetry={api.reload} />;
  if (!m) return <div className="space-y-2" role="status" aria-label="Loading the message"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-48" /></div>;
  const resend = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await apiPost<{ message: OutboxMessage }>(`/outbox/${encodeURIComponent(m.message_id)}/resend`);
      if (res?.message) setResent({ ...res.message, payload: res.message.payload ?? m.payload });
      toast.push("success", `Message ${m.message_id} resent — status ${res?.message?.status?.toLowerCase() ?? "updated"}.`);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3" data-testid="outbox-detail" data-message={m.message_id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-ui-sm font-bold">{m.subject}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-ui-2xs text-muted-foreground">
            <StatusChip status={m.status} tone={STATUS_TONE[m.status]} /><StatusChip status={m.kind} tone="neutral" />
            <span className="font-mono">{m.message_id}</span> · {m.channel} → {m.target} · {m.attempts} {m.attempts === 1 ? "attempt" : "attempts"}
          </div>
          {m.last_error && <div className="mt-1 text-ui-2xs font-semibold text-destructive">Last error: {m.last_error}</div>}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant={raw ? "primary" : "secondary"} icon={<Braces size={13} />} aria-pressed={raw} onClick={() => setRaw((r) => !r)} data-testid="raw-toggle">Raw JSON</Button>
          {permissions.admin && (
            <Button size="sm" icon={<RotateCw size={13} className={busy ? "animate-spin" : ""} />} disabled={busy} onClick={resend} data-testid="resend">Resend</Button>
          )}
        </div>
      </div>
      <InlineError text={err} testId="resend-error" />
      {raw ? (
        <pre className="max-h-[480px] overflow-auto rounded-lg border border-border bg-background/60 p-3 font-mono text-ui-2xs" data-testid="raw-json">{JSON.stringify(m.payload ?? null, null, 2)}</pre>
      ) : m.channel === "teams" ? (
        <TeamsFrame target={m.target} at={m.sent_at ?? m.created_at}><AdaptiveCardView card={m.payload} /></TeamsFrame>
      ) : (
        <EmailPreview m={m} />
      )}
      <p className="text-ui-2xs text-muted-foreground">Created {dateTime(m.created_at)}{m.sent_at ? ` · sent ${dateTime(m.sent_at)}` : ""}{m.status === "SIMULATED" ? " · SIMULATED: no webhook / SMTP configured, so nothing left the platform." : ""}</p>
    </div>
  );
}

const COLS: Column<OutboxMessage>[] = [
  { key: "created_at", header: "Created", render: (m) => <span className="num whitespace-nowrap text-ui-2xs">{dateTime(m.created_at).replace(/ UTC$/, "")}</span> },
  { key: "subject", header: "Message", render: (m) => (
    <span className="block min-w-0">
      <span className="line-clamp-1 text-ui-xs font-semibold">{m.subject}</span>
      <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-ui-2xs text-muted-foreground">
        <StatusChip status={m.kind} tone="neutral" />
        {m.channel === "teams" ? <Send size={11} className="text-teams" aria-label="Teams" /> : <Mail size={11} aria-label="email" />}
        <span className="truncate">{m.target}</span>
      </span>
    </span>
  ) },
  { key: "status", header: "Status", render: (m) => <StatusChip status={m.status} tone={STATUS_TONE[m.status]} /> },
];

export function Outbox() {
  const [kind, setKind] = useState("");
  const [channel, setChannel] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const api = useApi<OutboxMessage[]>(withQuery("/outbox", { kind, channel }));
  const rows = Array.isArray(api.data) ? api.data : [];
  return (
    <Card title="Teams outbox" icon={<Send size={16} />} delay={6} testId="outbox"
      subtitle="Every Adaptive Card, email and alert the app produced, newest first. SIMULATED means it was recorded here instead of sent."
      actions={<SourcePill source={api.source} as_of={api.as_of} degraded_reason={api.degraded_reason} />}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-ui-2xs font-semibold text-muted-foreground">Kind
          <select name="kind" aria-label="Filter by kind" className={SELECT} value={kind} onChange={(e) => setKind(e.target.value)} data-testid="outbox-kind">
            <option value="">All kinds</option>
            <option value="WEEKLY_DIGEST">Weekly digest</option>
            <option value="ALERT">Alert</option>
            <option value="ESCALATION">Escalation</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-ui-2xs font-semibold text-muted-foreground">Channel
          <select name="channel" aria-label="Filter by channel" className={SELECT} value={channel} onChange={(e) => setChannel(e.target.value)} data-testid="outbox-channel">
            <option value="">Teams + email</option>
            <option value="teams">Teams</option>
            <option value="email">Email</option>
          </select>
        </label>
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="min-w-0">
          {api.error && !rows.length ? <ErrorState compact error={api.error} title="The outbox could not load" onRetry={api.reload} />
            : api.loading && !rows.length ? <Skeleton className="h-40" />
            : (
              <DataTable columns={COLS} rows={rows} rowKey={(m) => m.message_id} onRowClick={(m) => setSel(m.message_id)} selectedKey={sel} dense maxHeight={560} caption="Outbox messages" testId="outbox-table"
                empty={<EmptyState compact title="No messages" message="Nothing matches these filters yet." />} />
            )}
        </div>
        <div className="min-w-0">
          {sel ? <MessageDetail key={sel} id={sel} /> : <EmptyState compact title="Select a message" message="Pick a row to see it as Teams or the inbox would show it." />}
        </div>
      </div>
    </Card>
  );
}
