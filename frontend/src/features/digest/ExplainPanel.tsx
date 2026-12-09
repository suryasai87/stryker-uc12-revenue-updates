// "Explain with AI": the agent reads governed data with read-only tools and explains a digest item. It may propose
// one triage action; nothing is written until the user confirms the signed, one-use proposal before it expires.
import { AnimatePresence, motion } from "framer-motion";
import { Bot, Check, CircleAlert, LoaderCircle, MessageSquareText, ShieldCheck, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { InlineError } from "../../components/Field";
import { Button } from "../../components/ui";
import { useToast } from "../../context/Toast";
import { usePoll } from "../../hooks/usePoll";
import { apiGet, apiPost, errorText, isEnvelope, newIdempotencyKey } from "../../lib/api";
import type { AgentRun, Envelope, WatchItem } from "../../lib/types";

export const AGENT_POLL_MS = 1500;

function useCountdown(expiresAt: string | null | undefined): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [expiresAt]);
  if (!expiresAt) return null;
  const t = new Date(expiresAt).getTime();
  return Number.isFinite(t) ? Math.max(0, Math.round((t - now) / 1000)) : null;
}

function mmss(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function ExplainPanel({ digestId, itemKey, onConfirmed }: { digestId: string; itemKey: string; onConfirmed?: (item: WatchItem) => void }) {
  const [run, setRun] = useState<AgentRun | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmed, setConfirmed] = useState<{ item: WatchItem; replayed: boolean } | null>(null);
  const [confirmErr, setConfirmErr] = useState<string | null>(null);
  const idem = useRef<string | null>(null);
  const navigate = useNavigate();
  const toast = useToast();

  const start = async () => {
    setStarting(true);
    setErr(null);
    setConfirmed(null);
    setConfirmErr(null);
    idem.current = null;
    try {
      const res = await apiPost<{ run: AgentRun }>("/agent/explain", { digest_id: digestId, item_key: itemKey });
      setRun(res?.run ?? null);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setStarting(false);
    }
  };

  const poll = useCallback(async () => {
    if (!run) return;
    try {
      const body = await apiGet<Envelope<AgentRun> | AgentRun>(`/agent/runs/${encodeURIComponent(run.run_id)}`);
      const next = isEnvelope(body) ? (body.data as AgentRun) : (body as AgentRun);
      if (next && next.run_id) setRun(next);
    } catch (e) {
      setErr(errorText(e));
      setRun((r) => (r ? { ...r, status: "FAILED", error: errorText(e) } : r));
    }
  }, [run]);
  usePoll(poll, AGENT_POLL_MS, run?.status === "RUNNING");

  const proposal = run?.result?.proposal ?? null;
  const left = useCountdown(proposal?.expires_at);
  const expired = proposal ? left === 0 : false;

  const confirm = async () => {
    if (!run || !proposal) return;
    setConfirming(true);
    setConfirmErr(null);
    if (!idem.current) idem.current = newIdempotencyKey();
    try {
      const res = await apiPost<{ item: WatchItem; replayed: boolean }>(`/agent/runs/${encodeURIComponent(run.run_id)}/confirm`,
        { confirmation_token: proposal.confirmation_token, idempotency_key: idem.current });
      setConfirmed(res);
      if (res?.item) onConfirmed?.(res.item);
      toast.push("success", `${proposal.action.toLowerCase()} confirmed${res?.replayed ? " (already recorded)" : ""}.`);
    } catch (e) {
      setConfirmErr(errorText(e));
    } finally {
      setConfirming(false);
    }
  };

  const running = run?.status === "RUNNING";
  return (
    <section className="space-y-3 rounded-xl border border-ai/35 bg-ai/5 p-3.5" data-testid="explain-panel" aria-label="Explain with AI">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-ai/15 text-ai"><Bot size={15} /></span>
          <div>
            <div className="text-ui-sm font-bold">Explain with AI</div>
            <div className="text-ui-2xs text-muted-foreground">{run?.model ?? "databricks-claude-sonnet-5"} · read-only tools · grounded in this digest</div>
          </div>
        </div>
        <Button size="sm" variant="primary" icon={running || starting ? <LoaderCircle size={13} className="animate-spin" /> : <Sparkles size={13} />}
          disabled={running || starting} onClick={start} data-testid="explain-button">
          {run ? (running ? "Explaining…" : "Explain again") : "Explain with AI"}
        </Button>
      </div>
      <InlineError text={err} testId="explain-error" />

      {run && (
        <ol className="space-y-1" data-testid="agent-steps" aria-label="Agent steps">
          {run.steps.map((s, i) => (
            <motion.li key={`${s.at}-${i}`} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.25, ease: "easeOut" }}
              className="flex items-center gap-2 text-ui-xs" data-testid="agent-step" data-kind={s.kind}>
              {s.ok ? <Check size={12} className="shrink-0 text-success" /> : <CircleAlert size={12} className="shrink-0 text-warning" />}
              <span className="rounded bg-muted px-1 font-mono text-[10px] uppercase text-muted-foreground">{s.kind}</span>
              <span className={s.kind === "tool" ? "font-mono text-ui-2xs" : ""}>{s.label}</span>
            </motion.li>
          ))}
          {running && <li className="flex items-center gap-2 text-ui-xs text-muted-foreground"><LoaderCircle size={12} className="animate-spin" /> working…</li>}
        </ol>
      )}

      {run?.status === "FAILED" && <InlineError text={run.error ?? "The agent run failed."} testId="agent-failed" />}

      {run?.status === "COMPLETED" && run.result && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut" }} className="space-y-3" data-testid="agent-result">
          <p className="text-ui-sm leading-relaxed" data-testid="agent-summary">{run.result.summary}</p>
          {run.result.drivers.length > 0 && (
            <ul className="space-y-1.5" aria-label="Drivers">
              {run.result.drivers.map((d, i) => (
                <li key={i} className="text-ui-xs" data-testid="agent-driver">
                  <span>{d.text}</span>
                  <span className="ml-1.5 inline-flex flex-wrap gap-1 align-middle">
                    {d.evidence_ids.map((id) => (
                      <span key={id} className="rounded border border-border bg-background/60 px-1 font-mono text-[10px] text-muted-foreground" title="Evidence returned by the agent's tools" data-testid="evidence-chip">{id}</span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {run.result.follow_ups.length > 0 && (
            <div>
              <div className="mb-1 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Ask next</div>
              <div className="flex flex-wrap gap-1.5">
                {run.result.follow_ups.map((q) => (
                  <button key={q} type="button" data-testid="follow-up"
                    onClick={() => navigate(`/chat?q=${encodeURIComponent(q)}`)}
                    className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/8 px-2.5 py-1 text-left text-ui-2xs font-semibold text-primary hover:bg-primary/15">
                    <MessageSquareText size={11} aria-hidden /> {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          <AnimatePresence>
            {proposal && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.35, ease: "easeOut" }}
                className="rounded-lg border border-warning/45 bg-warning/8 p-3" data-testid="proposal-card">
                <div className="text-ui-sm">
                  <span className="font-semibold">The agent proposes: </span>
                  <span className="font-extrabold" data-testid="proposal-action">{proposal.action}</span>
                  {proposal.owner && <span> → {proposal.owner}</span>}
                  <span className="text-muted-foreground"> — reason “{proposal.reason}”</span>
                </div>
                <p className="mt-1 flex items-center gap-1 text-ui-2xs text-muted-foreground">
                  <ShieldCheck size={12} aria-hidden /> Nothing is written until you confirm. The proposal is signed, single-use and bound to you and this item's status.
                </p>
                {confirmed ? (
                  <div className="mt-2 flex items-center gap-1.5 text-ui-xs font-semibold text-success" data-testid="proposal-confirmed">
                    <Check size={13} /> Confirmed — the item is now {confirmed.item?.status?.toLowerCase() ?? "updated"}{confirmed.replayed ? " (already recorded)" : ""}.
                  </div>
                ) : expired ? (
                  <div className="mt-2 flex items-center gap-1.5 text-ui-xs font-semibold text-muted-foreground" data-testid="proposal-expired">
                    <X size={13} /> Proposal expired — explain again.
                  </div>
                ) : (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="cta" onClick={confirm} disabled={confirming} data-testid="confirm-proposal">
                      {confirming ? "Confirming…" : `Confirm ${proposal.action.toLowerCase()}`}
                    </Button>
                    {left !== null && <span className="font-mono text-ui-2xs text-muted-foreground" data-testid="proposal-countdown">expires in {mmss(left)}</span>}
                  </div>
                )}
                <div className="mt-2"><InlineError text={confirmErr} testId="confirm-error" /></div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </section>
  );
}
