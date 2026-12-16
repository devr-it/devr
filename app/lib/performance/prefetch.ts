/*
 * Warms up code the person is likely to need next (a lazily loaded chunk,
 * say) while the browser has nothing better to do.
 */

/** Runs `task` when the browser is idle, or on the next turn where idle callbacks are missing. */
function whenIdle(task: () => void) {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(() => task());
  } else {
    setTimeout(task, 1);
  }
}

/**
 * Starts `importFn` once the browser is idle. A failed prefetch is ignored:
 * the real import later tries again and reports its own error. Does nothing
 * during server rendering.
 */
export function prefetchComponent(importFn: () => Promise<unknown>): void {
  if (typeof window === 'undefined') {
    return;
  }

  whenIdle(() => {
    Promise.resolve()
      .then(importFn)
      .catch(() => undefined);
  });
}
