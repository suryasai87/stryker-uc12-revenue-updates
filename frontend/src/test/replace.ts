import { onTestFinished } from "vitest";

/**
 * Swap one method / property for the duration of the current test (restored when it finishes) — a typed stand-in
 * for spies on browser APIs jsdom does not implement (canvas, anchors, object URLs).
 */
export function replaceMethod<T extends object, K extends keyof T>(target: T, key: K, impl: T[K]): void {
  const had = Object.prototype.hasOwnProperty.call(target, key);
  const original = target[key];
  Object.defineProperty(target, key, { configurable: true, writable: true, value: impl });
  onTestFinished(() => {
    if (had) Object.defineProperty(target, key, { configurable: true, writable: true, value: original });
    else delete (target as Record<PropertyKey, unknown>)[key as PropertyKey];
  });
}
