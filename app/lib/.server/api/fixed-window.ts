/*
 * A per-key fixed-window counter: each key may be used `limit` times per
 * `windowMs`. Memory is bounded: once the table grows past `sweepAbove` keys,
 * expired windows are dropped on the next use.
 *
 * This lives in one isolate's memory, so it slows down a single noisy client
 * rather than being a global quota.
 */

export type WindowVerdict = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface FixedWindowLimiter {
  take(key: string, now?: number): WindowVerdict;
  readonly size: number;
}

export function createFixedWindowLimiter(options: {
  limit: number;
  windowMs: number;
  sweepAbove?: number;
}): FixedWindowLimiter {
  const { limit, windowMs, sweepAbove = 1_000 } = options;
  const windows = new Map<string, { used: number; endsAt: number }>();

  function sweep(now: number): void {
    for (const [key, window] of windows) {
      if (window.endsAt <= now) {
        windows.delete(key);
      }
    }
  }

  return {
    get size() {
      return windows.size;
    },

    take(key, now = Date.now()) {
      if (windows.size > sweepAbove) {
        sweep(now);
      }

      const existing = windows.get(key);
      const window = existing && existing.endsAt > now ? existing : { used: 0, endsAt: now + windowMs };

      if (window.used >= limit) {
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((window.endsAt - now) / 1000)) };
      }

      window.used += 1;
      windows.set(key, window);

      return { allowed: true };
    },
  };
}
