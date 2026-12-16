/*
 * Timings of what people wait for in the studio, kept in memory for the
 * development overlay (components/debug/PerformanceMonitor) and the console
 * (`window.__DEVR_PERFORMANCE__.report()`).
 *
 * A journey is a named span: markStart(journey) opens it, extra labels mark
 * steps along the way, and markEnd(journey, label) records the time since it
 * opened. Nothing here leaves the browser.
 */
import { formatReport } from './metrics-report';
import { createScopedLogger as scopedLogger } from '~/utils/logger';

const log = scopedLogger('Performance');

type Details = Record<string, any>;

/** One finished timing: `duration` in ms, `timestamp` is wall-clock time when it was recorded. */
export interface PerformanceMetric {
  name: string;
  duration: number;
  timestamp: number;
  metadata?: Details;
}

const inBrowser = () => typeof window !== 'undefined' && typeof performance !== 'undefined';

/** Adds a mark to the browser's performance timeline, where devtools show it; never throws. */
function timelineMark(name: string, startTime?: number) {
  try {
    performance.mark(name, startTime === undefined ? undefined : { startTime });
  } catch {
    // Old browsers reject the options argument; the timeline is only a convenience.
  }
}

class JourneyTimer {
  #metrics: PerformanceMetric[] = [];

  /** When each open journey started, in performance.now() time. */
  #openJourneys = new Map<string, number>();

  /** Opens `journey` (label "start") or marks a step of it; `startTime` backdates the opening. */
  markStart(journey: string, label = 'start', startTime?: number) {
    if (!inBrowser()) {
      return;
    }

    timelineMark(`${journey}:${label}`, startTime);

    if (label === 'start') {
      this.#openJourneys.set(journey, startTime ?? performance.now());
    }
  }

  /** Closes `journey` and records how long it took; null when it was never opened. */
  markEnd(journey: string, label = 'end', metadata?: Details): number | null {
    if (!inBrowser()) {
      return null;
    }

    const startedAt = this.#openJourneys.get(journey);

    if (startedAt === undefined) {
      return null;
    }

    this.#openJourneys.delete(journey);
    timelineMark(`${journey}:${label}`);

    const duration = performance.now() - startedAt;
    this.recordMetric(`${journey}:${label}`, duration, metadata);

    return duration;
  }

  /** Stores a finished timing (browser only); logged in development builds. */
  recordMetric(name: string, duration: number, metadata?: Details) {
    if (!inBrowser()) {
      return;
    }

    this.#metrics.push({ name, duration, timestamp: Date.now(), metadata });

    if (!import.meta.env.DEV) {
      return;
    }

    log.debug(`${name}: ${duration.toFixed(2)}ms`, metadata ?? '');
  }

  /** A copy; changing it does not touch what is stored. */
  getMetrics(): Array<PerformanceMetric> {
    return this.#metrics.slice();
  }

  clear() {
    this.#metrics = [];
    this.#openJourneys.clear();
  }

  /** Plain-text summary per journey, as printed by the console helper. */
  generateReport() {
    return formatReport(this.#metrics);
  }
}

export const performanceMonitor = new JourneyTimer();

const LAUNCH = 'app-launch';

export const journeys = {
  /** From the first byte of the page (time 0) to a composer that takes typing. */
  appLaunch: {
    start: () => performanceMonitor.markStart(LAUNCH, 'start', 0),
    reactHydrated: () => performanceMonitor.markStart(LAUNCH, 'react-hydrated'),
    interactive: (metadata?: Details) => performanceMonitor.markEnd(LAUNCH, 'interactive', metadata),
  },
};

type EntryHandler = (entries: PerformanceEntry[]) => void;

function observeEntries(type: string, onEntries: EntryHandler) {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes(type)) {
    return;
  }

  try {
    new PerformanceObserver((list) => onEntries(list.getEntries())).observe({ type, buffered: true });
  } catch {
    // The browser lists the type but refuses to observe it.
  }
}

/** Records layout shift (running total), largest contentful paint and first input delay. */
export function observeWebVitals(): void {
  if (!inBrowser()) {
    return;
  }

  let layoutShift = 0;

  observeEntries('layout-shift', (entries) => {
    for (const entry of entries as Array<PerformanceEntry & { value?: number; hadRecentInput?: boolean }>) {
      if (!entry.hadRecentInput) {
        layoutShift += entry.value ?? 0;
        performanceMonitor.recordMetric('web-vitals:cls', layoutShift);
      }
    }
  });

  observeEntries('largest-contentful-paint', (entries) => {
    const latest = entries.at(-1);

    if (latest) {
      performanceMonitor.recordMetric('web-vitals:lcp', latest.startTime);
    }
  });

  observeEntries('first-input', (entries) => {
    for (const entry of entries as Array<PerformanceEntry & { processingStart: number }>) {
      performanceMonitor.recordMetric('web-vitals:fid', entry.processingStart - entry.startTime);
    }
  });
}

/* Console access while debugging: window.__DEVR_PERFORMANCE__.report() */
if (typeof window === 'object') {
  const printReport = () => console.log(performanceMonitor.generateReport());
  Object.assign(window, { __DEVR_PERFORMANCE__: { monitor: performanceMonitor, journeys, report: printReport } });
}
