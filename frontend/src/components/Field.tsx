import { ReactNode, useId } from "react";

export const INPUT = "w-full rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-ui-sm text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** Label + control + hint/error. `children` receives the generated id for the control. */
export function Field({ label, hint, error, children, required }: {
  label: ReactNode; hint?: ReactNode; error?: ReactNode; required?: boolean; children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-ui-xs font-semibold text-foreground">
        {label}{required && <span className="text-destructive" aria-hidden> *</span>}
      </label>
      {children(id)}
      {hint && !error && <p className="text-ui-2xs text-muted-foreground">{hint}</p>}
      {error && <p className="text-ui-2xs font-semibold text-destructive" role="alert">{error}</p>}
    </div>
  );
}

/** Inline error banner for a failed write (the server's `detail`). */
export function InlineError({ text, testId = "inline-error" }: { text: string | null | undefined; testId?: string }) {
  if (!text) return null;
  return (
    <div role="alert" data-testid={testId} className="rounded-lg border border-destructive/45 bg-destructive/10 px-3 py-2 text-ui-xs font-medium text-destructive">
      {text}
    </div>
  );
}
