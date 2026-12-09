export type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "violet" | "primary";

const TONE: Record<Tone, string> = {
  success: "bg-success/12 text-success border-success/35",
  warning: "bg-warning/12 text-warning border-warning/40",
  danger: "bg-destructive/12 text-destructive border-destructive/40",
  info: "bg-info/12 text-info border-info/35",
  neutral: "bg-muted text-muted-foreground border-border",
  violet: "bg-violet/15 text-violet border-violet/40",
  primary: "bg-primary/12 text-primary border-primary/40",
};

// Statuses across digests, watch items, outbox, jobs and DQ → tone. Anything else is neutral unless a tone is passed.
const AUTO: Record<string, Tone> = {
  NEW: "info", ACKNOWLEDGED: "primary", ASSIGNED: "violet", ESCALATED: "danger", DISMISSED: "neutral", RESOLVED: "success",
  CRITICAL: "danger", HIGH: "warning", MEDIUM: "info", LOW: "neutral", INFO: "neutral",
  SIMULATED: "warning", SENT: "success", FAILED: "danger", PENDING: "info", LIVE: "success",
  PASS: "success", WARN: "warning", FAIL: "danger",
  SUCCESS: "success", RUNNING: "info", QUEUED: "info", TERMINATING: "info", TERMINATED: "neutral", SKIPPED: "neutral",
  INTERNAL_ERROR: "danger", CANCELED: "neutral", CANCELLED: "neutral", TIMEDOUT: "danger", PAUSED: "warning", UNPAUSED: "success",
  COMPLETED: "success", ACTIVE: "primary", IN_RENEWAL: "info", EXPIRED: "danger", EXPIRED_SELLING: "danger", EXPIRING: "warning",
  ZERO: "warning", NEGATIVE: "danger", OPEN_CASE: "warning", MDM_BLOCK_NOT_IN_ERP: "danger", LEGAL_REVIEW: "warning",
  BLOCKED: "danger", UNDER_REVIEW: "warning", CLEAR: "success", OPEN: "warning", CLOSED: "neutral",
  SCHEDULE: "neutral", APP_RUN_NOW: "primary", BACKFILL: "violet", MANUAL: "info", LIVE_FROM_GOLD: "warning",
  GRANT: "success", REVOKE: "danger",
};

/** Small status chip; tone auto-derived from request / step / wave statuses. */
export function StatusChip({ status, tone, label, className = "" }: { status: string | null | undefined; tone?: Tone; label?: string; className?: string }) {
  if (!status) return <span className="text-muted-foreground">—</span>;
  const t = tone ?? AUTO[status.toUpperCase()] ?? "neutral";
  return (
    <span data-testid="status-chip" data-tone={t}
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-px text-ui-2xs font-bold uppercase tracking-wide ${TONE[t]} ${className}`}>
      {label ?? status.replace(/_/g, " ")}
    </span>
  );
}
