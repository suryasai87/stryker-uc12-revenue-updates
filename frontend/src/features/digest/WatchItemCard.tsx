// A watch item with governed triage: actions shown only when the view may act (item.can_act), a reason for
// Dismiss / Escalate / Reopen / Resolve, an owner for Assign, expected_status sent for optimistic concurrency, and the
// server's 403 / 409 detail shown inline. The item's event history loads underneath.
import { motion } from "framer-motion";
import { ArrowUpCircle, CheckCheck, CircleCheck, History, RotateCcw, UserPlus, XCircle } from "lucide-react";
import { ReactNode, useState } from "react";
import { Field, InlineError, INPUT } from "../../components/Field";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import { useToast } from "../../context/Toast";
import { useApi } from "../../hooks/useApi";
import { apiPost, errorText } from "../../lib/api";
import { ago, dateTime, until } from "../../lib/format";
import type { WatchAction, WatchActionRequest, WatchItem, WatchItemEvent, WatchStatus } from "../../lib/types";

const ACTIONS: { action: WatchAction; label: string; icon: ReactNode; when: WatchStatus[]; needsReason: boolean; needsOwner?: boolean }[] = [
  { action: "ACKNOWLEDGE", label: "Acknowledge", icon: <CheckCheck size={13} />, when: ["NEW", "ESCALATED"], needsReason: false },
  { action: "ASSIGN", label: "Assign", icon: <UserPlus size={13} />, when: ["NEW", "ACKNOWLEDGED", "ASSIGNED", "ESCALATED"], needsReason: false, needsOwner: true },
  { action: "ESCALATE", label: "Escalate", icon: <ArrowUpCircle size={13} />, when: ["NEW", "ACKNOWLEDGED", "ASSIGNED"], needsReason: true },
  { action: "DISMISS", label: "Dismiss", icon: <XCircle size={13} />, when: ["NEW", "ACKNOWLEDGED", "ASSIGNED", "ESCALATED"], needsReason: true },
  { action: "RESOLVE", label: "Resolve", icon: <CircleCheck size={13} />, when: ["NEW", "ACKNOWLEDGED", "ASSIGNED", "ESCALATED"], needsReason: true },
  { action: "REOPEN", label: "Reopen", icon: <RotateCcw size={13} />, when: ["DISMISSED", "RESOLVED"], needsReason: true },
];

export const REASON_MIN = 5;
const ESC_LABEL = ["none", "Regional Lead", "Division Head", "Chief Compliance Officer"];

function EventHistory({ itemId, tick }: { itemId: string; tick: number }) {
  const ev = useApi<WatchItemEvent[]>(`/watch-items/${encodeURIComponent(itemId)}/events`, [tick]);
  const rows = Array.isArray(ev.data) ? ev.data : [];
  return (
    <div data-testid="watch-events">
      <div className="mb-1 flex items-center gap-1.5 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground"><History size={12} /> Event history</div>
      {ev.error && !rows.length ? (
        <p className="text-ui-2xs text-muted-foreground">The event history could not load ({ev.error.detail || ev.error.message}).</p>
      ) : !rows.length ? (
        <p className="text-ui-2xs text-muted-foreground">{ev.loading ? "Loading…" : "No events yet."}</p>
      ) : (
        <ol className="space-y-1 border-l border-border pl-3">
          {rows.map((e) => (
            <li key={e.event_id} className="relative text-ui-2xs" data-testid="watch-event">
              <span className="absolute -left-[15.5px] top-1 h-2 w-2 rounded-full bg-primary/70" aria-hidden />
              <span className="font-semibold">{e.event_type.replace(/_/g, " ").toLowerCase()}</span>
              {e.from_status && e.to_status && <span className="text-muted-foreground"> · {e.from_status} → {e.to_status}</span>}
              <span className="text-muted-foreground"> · {e.actor} · {e.source === "agent_proposal" ? "confirmed agent proposal · " : ""}{dateTime(e.at)}</span>
              {e.reason && <div className="text-muted-foreground">“{e.reason}”</div>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function WatchItemCard({ item: initial, onChanged }: { item: WatchItem; onChanged?: (item: WatchItem) => void }) {
  const [item, setItem] = useState<WatchItem>(initial);
  const [pending, setPending] = useState<WatchAction | null>(null);
  const [reason, setReason] = useState("");
  const [owner, setOwner] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const toast = useToast();

  // a newer copy from the parent (e.g. after an agent proposal was confirmed) replaces the local one
  const [seen, setSeen] = useState(initial);
  if (initial !== seen) {
    setSeen(initial);
    setItem(initial);
  }

  const spec = ACTIONS.find((a) => a.action === pending);
  const reasonOk = !spec?.needsReason || reason.trim().length >= REASON_MIN;
  const ownerOk = !spec?.needsOwner || owner.trim().length > 0;

  const submit = async () => {
    if (!spec) return;
    setBusy(true);
    setErr(null);
    const body: WatchActionRequest = { action: spec.action, expected_status: item.status };
    if (reason.trim()) body.reason = reason.trim();
    if (spec.needsOwner) body.owner = owner.trim();
    try {
      const res = await apiPost<{ item: WatchItem; event: WatchItemEvent }>(`/watch-items/${encodeURIComponent(item.item_id)}/action`, body);
      const next = res?.item ?? item;
      setItem(next);
      setPending(null);
      setReason("");
      setOwner("");
      setTick((t) => t + 1);
      onChanged?.(next);
      toast.push("success", `${spec.label}: ${item.channel_name} is now ${next.status.toLowerCase()}.`);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const available = ACTIONS.filter((a) => a.when.includes(item.status));
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: "easeOut" }}
      className="space-y-3 rounded-lg border border-border/80 bg-card/50 p-3" data-testid="watch-item" data-status={item.status}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusChip status={item.status} />
            <StatusChip status={item.severity} />
            <span className="font-mono text-ui-2xs text-muted-foreground">{item.section.replace(/_/g, " ")} · {item.item_id}</span>
          </div>
          <div className="mt-1 text-ui-sm font-bold">{item.title}</div>
          <div className="text-ui-xs text-muted-foreground">{item.detail}</div>
        </div>
        <div className="text-right text-ui-2xs text-muted-foreground">
          {item.owner && <div>owner <span className="font-semibold text-foreground">{item.owner}</span></div>}
          {item.escalation_level > 0 && <div className="text-destructive">escalated to {item.escalation_target ?? ESC_LABEL[item.escalation_level] ?? `level ${item.escalation_level}`}</div>}
          {item.ack_due_at && ["NEW", "ESCALATED"].includes(item.status) && (
            <div className={item.sla_breached || new Date(item.ack_due_at).getTime() < Date.now() ? "font-semibold text-destructive" : ""} data-testid="ack-due">
              {item.sla_breached ? "ack SLA breached · " : "ack "}{new Date(item.ack_due_at).getTime() < Date.now() ? until(item.ack_due_at) : `due ${until(item.ack_due_at)}`}
            </div>
          )}
          <div>first seen {ago(item.first_seen_at)}</div>
        </div>
      </div>

      {item.can_act ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Triage actions">
            {available.map((a) => (
              <Button key={a.action} size="sm" variant={pending === a.action ? "primary" : "secondary"} icon={a.icon}
                aria-pressed={pending === a.action} data-testid={`action-${a.action}`}
                onClick={() => { setPending((p) => (p === a.action ? null : a.action)); setErr(null); }}>
                {a.label}
              </Button>
            ))}
          </div>
          {spec && (
            <div className="space-y-2 rounded-lg border border-border bg-background/40 p-2.5" data-testid="action-form">
              {spec.needsOwner && (
                <Field label="Owner (email)" required>{(id) => (
                  <input id={id} type="email" value={owner} onChange={(e) => setOwner(e.target.value)} className={INPUT} placeholder="name@company.com" data-testid="owner-input" />
                )}</Field>
              )}
              <Field label={spec.needsReason ? "Reason" : "Note (optional)"} required={spec.needsReason}
                hint={spec.needsReason ? `At least ${REASON_MIN} characters — it is stored on the item's audit trail.` : undefined}>{(id) => (
                <textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} data-testid="reason-input" />
              )}</Field>
              <InlineError text={err} testId="action-error" />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => { setPending(null); setErr(null); }}>Cancel</Button>
                <Button size="sm" variant="primary" disabled={busy || !reasonOk || !ownerOk} onClick={submit} data-testid="action-submit">
                  {busy ? "Saving…" : `${spec.label}`}
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <p className="text-ui-2xs text-muted-foreground" data-testid="read-only-note">Read-only for this view — triage on this section belongs to another role.</p>
      )}
      <EventHistory itemId={item.item_id} tick={tick} />
    </motion.div>
  );
}
