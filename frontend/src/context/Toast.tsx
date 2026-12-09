import { AnimatePresence, motion } from "framer-motion";
import { CheckCircle2, Info, TriangleAlert, X } from "lucide-react";
import { createContext, ReactNode, useCallback, useContext, useMemo, useRef, useState } from "react";

export type ToastTone = "success" | "error" | "info";
interface ToastItem { id: number; tone: ToastTone; text: string }
interface ToastApi { push: (tone: ToastTone, text: string) => void }

const Ctx = createContext<ToastApi | null>(null);

const TONE: Record<ToastTone, { cls: string; icon: ReactNode }> = {
  success: { cls: "border-success/45 text-success", icon: <CheckCircle2 size={15} /> },
  error: { cls: "border-destructive/50 text-destructive", icon: <TriangleAlert size={15} /> },
  info: { cls: "border-info/45 text-info", icon: <Info size={15} /> },
};

/** Bottom-right toasts for write results (the server's `detail` on 4xx / 503). Auto-dismiss after 6 s. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const push = useCallback((tone: ToastTone, text: string) => {
    const id = ++seq.current;
    setItems((xs) => [...xs.slice(-3), { id, tone, text }]);
    setTimeout(() => dismiss(id), 6000);
  }, [dismiss]);
  const api = useMemo(() => ({ push }), [push]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[3000] flex w-[min(92vw,380px)] flex-col gap-2" aria-live="polite" data-testid="toasts">
        <AnimatePresence>
          {items.map((t) => (
            <motion.div key={t.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.3, ease: "easeOut" }} role={t.tone === "error" ? "alert" : "status"} data-testid="toast" data-tone={t.tone}
              className={`pointer-events-auto flex items-start gap-2 rounded-lg border bg-popover p-3 text-ui-xs shadow-2xl ${TONE[t.tone].cls}`}>
              <span className="mt-px shrink-0">{TONE[t.tone].icon}</span>
              <span className="min-w-0 flex-1 text-popover-foreground">{t.text}</span>
              <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss" className="rounded p-0.5 text-muted-foreground hover:text-foreground"><X size={13} /></button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Ctx.Provider>
  );
}

/** Toast API; outside a provider it is a no-op so components stay usable in isolation. */
export function useToast(): ToastApi {
  return useContext(Ctx) ?? NOOP;
}
const NOOP: ToastApi = { push: () => {} };
