import { useEffect, useState } from "react";
import { AdaptiveCardView, TeamsFrame } from "../../components/AdaptiveCardView";
import { EmptyState } from "../../components/EmptyState";
import { Modal } from "../../components/Modal";
import { Skeleton } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { apiGet, errorText, isEnvelope } from "../../lib/api";
import type { OutboxMessage } from "../../lib/types";

/** Load outbox messages in order until the first Teams WEEKLY_DIGEST one (GET /api/outbox/{id}, with payload). */
export async function firstTeamsDigest(ids: string[]): Promise<OutboxMessage | null> {
  for (const id of ids) {
    const body = await apiGet<unknown>(`/outbox/${encodeURIComponent(id)}`);
    const m = (isEnvelope(body) ? body.data : body) as OutboxMessage | null;
    if (m && m.channel === "teams" && m.kind === "WEEKLY_DIGEST") return m;
  }
  return null;
}

/** "View Teams card": the digest's Adaptive Card as Teams would show it. */
export function TeamsCardModal({ open, onClose, ids }: { open: boolean; onClose: () => void; ids: string[] }) {
  const [state, setState] = useState<{ loading: boolean; msg: OutboxMessage | null; error: string | null }>({ loading: false, msg: null, error: null });
  const key = ids.join(",");
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setState({ loading: true, msg: null, error: null });
    firstTeamsDigest(ids)
      .then((msg) => { if (live) setState({ loading: false, msg, error: null }); })
      .catch((e: unknown) => { if (live) setState({ loading: false, msg: null, error: errorText(e) }); });
    return () => { live = false; };
  }, [open, key]); // ids is captured through key
  const m = state.msg;
  return (
    <Modal open={open} onClose={onClose} width={640} testId="teams-card-modal" title="Teams card for this digest"
      subtitle={m ? <span className="inline-flex items-center gap-1.5">{m.subject} <StatusChip status={m.status} /></span> : "The Adaptive Card the Teams adapter posted (or simulated) for this week."}>
      {state.loading ? (
        <div className="space-y-2" role="status" aria-label="Loading the Teams card"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-40 w-full" /></div>
      ) : state.error ? (
        <EmptyState compact title="The Teams card could not load" message={state.error} />
      ) : !m ? (
        <EmptyState compact title="No Teams card for this digest" message="The digest produced no Teams WEEKLY_DIGEST message (the Teams rule may be off)." />
      ) : (
        <div className="space-y-2">
          {m.status === "SIMULATED" && (
            <p className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-ui-2xs font-semibold text-warning">
              SIMULATED — no Teams webhook is configured, so the card was recorded in the outbox instead of posted.
            </p>
          )}
          <TeamsFrame target={m.target} at={m.sent_at ?? m.created_at}>
            <AdaptiveCardView card={m.payload} />
          </TeamsFrame>
        </div>
      )}
    </Modal>
  );
}
