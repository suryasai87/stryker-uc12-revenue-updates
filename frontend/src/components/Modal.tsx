import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";
import { ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";

function useDialogFocus(open: boolean, onClose: () => void, panel: React.RefObject<HTMLDivElement | null>) {
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    opener.current = document.activeElement;
    const t = setTimeout(() => {
      if (panel.current && !panel.current.contains(document.activeElement)) panel.current.focus();
    }, 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      document.removeEventListener("keydown", onKey);
      const o = opener.current as HTMLElement | null;
      if (o && typeof o.focus === "function") o.focus();
    };
  }, [open, onClose, panel]);
}

/** Centered modal dialog: Esc / backdrop closes, focus moves in and returns to the opener. */
export function Modal({ open, onClose, title, subtitle, children, footer, width = 560, testId = "modal" }: {
  open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; width?: number; testId?: string;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  useDialogFocus(open, onClose, panel);
  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[1200] grid place-items-center p-4">
          <motion.div className="absolute inset-0 bg-black/55" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: still ? 0 : 0.2 }} onClick={onClose} aria-hidden />
          <motion.div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-testid={testId}
            initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8 }}
            transition={still ? { duration: 0 } : { type: "spring", stiffness: 260, damping: 28 }}
            style={{ width: `min(96vw, ${width}px)` }}
            className="relative flex max-h-[90vh] flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl outline-none">
            <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-3.5">
              <div className="min-w-0">
                <h2 id={titleId} className="text-ui-lg font-bold leading-snug">{title}</h2>
                {subtitle && <p className="mt-0.5 text-ui-xs text-muted-foreground">{subtitle}</p>}
              </div>
              <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><X size={16} /></button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>}
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** Right-side drawer (channel drill-down, outbox message). */
export function SideDrawer({ open, onClose, title, subtitle, children, width = 760, testId = "side-drawer", headerExtra }: {
  open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode; width?: number; testId?: string; headerExtra?: ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  useDialogFocus(open, onClose, panel);
  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[1100] flex justify-end">
          <motion.div className="absolute inset-0 bg-black/45" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: still ? 0 : 0.2 }} onClick={onClose} aria-hidden />
          <motion.div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-testid={testId}
            initial={{ x: still ? 0 : width }} animate={{ x: 0 }} exit={{ x: still ? 0 : width }}
            transition={still ? { duration: 0 } : { type: "spring", stiffness: 260, damping: 30 }}
            style={{ width: `min(100vw, ${width}px)` }} className="relative flex h-full flex-col border-l border-border bg-background shadow-2xl outline-none">
            <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div className="min-w-0">
                <h2 id={titleId} className="break-words text-ui-lg font-bold">{title}</h2>
                {subtitle && <div className="mt-0.5 text-ui-xs text-muted-foreground">{subtitle}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {headerExtra}
                <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><X size={16} /></button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
