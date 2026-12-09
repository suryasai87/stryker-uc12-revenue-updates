import { useEffect, useRef } from "react";

/**
 * Call `tick` every `ms` while `active` is true (first call after `ms`). The latest `tick` is always used, an
 * in-flight tick is never overlapped, and the timer stops on unmount or when `active` turns false.
 */
export function usePoll(tick: () => Promise<void> | void, ms: number, active: boolean) {
  const fn = useRef(tick);
  fn.current = tick;
  useEffect(() => {
    if (!active) return undefined;
    let busy = false;
    let stopped = false;
    const id = setInterval(() => {
      if (busy || stopped) return;
      busy = true;
      Promise.resolve()
        .then(() => fn.current())
        .catch(() => undefined)
        .finally(() => { busy = false; });
    }, ms);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [ms, active]);
}
