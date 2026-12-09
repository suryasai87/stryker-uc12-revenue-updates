import { Check, Copy } from "lucide-react";
import { useState } from "react";

/** One-click copy to clipboard with a brief "Copied" confirmation. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1600);
    } catch {
      setDone(false);
    }
  };
  return (
    <button type="button" onClick={copy} data-testid="copy-button" aria-label={done ? "Copied" : label}
      className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-ui-2xs font-semibold text-muted-foreground hover:bg-accent hover:text-foreground">
      {done ? <Check size={12} className="text-success" /> : <Copy size={12} />}
      {done ? "Copied" : label}
    </button>
  );
}
