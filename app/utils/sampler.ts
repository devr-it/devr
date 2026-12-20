/**
 * Rate-limits `fn` to one run per `interval` ms without losing the final value.
 *
 * A call made when the window is open runs straight away. Calls made while the
 * window is closed only remember their arguments; once the window reopens, the
 * most recent of them runs. Calls in between are dropped.
 */
export function createSampler<T extends (...args: any[]) => any>(fn: T, interval: number): T {
  let pending: Parameters<T> | null = null;
  let lastRunAt = 0;
  let trailingTimer: ReturnType<typeof setTimeout> | null = null;

  function sampled(this: unknown, ...args: Parameters<T>) {
    const startedAt = Date.now();
    const sinceLastRun = startedAt - lastRunAt;
    pending = args;

    if (sinceLastRun >= interval) {
      lastRunAt = startedAt;
      pending = null;
      fn.apply(this, args);

      return;
    }

    if (trailingTimer) {
      return;
    }

    trailingTimer = setTimeout(() => {
      trailingTimer = null;
      lastRunAt = Date.now();

      const latest = pending;
      pending = null;

      if (latest) {
        fn.apply(this, latest);
      }
    }, interval - sinceLastRun);
  }

  return sampled as T;
}
