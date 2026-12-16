/*
 * Summaries of recorded timings: percentiles and the text report the
 * performance overlay shows. No timers or browser APIs here.
 */

export interface Percentiles {
  p50: number;
  p75: number;
  p95: number;
  p99: number;
}

/** Nearest-rank percentile of an ascending list; 0 for an empty one. */
export function nearestRank(sortedAscending: readonly number[], percent: number): number {
  if (sortedAscending.length === 0) {
    return 0;
  }

  const rank = Math.ceil((percent / 100) * sortedAscending.length);

  return sortedAscending[Math.min(sortedAscending.length, Math.max(1, rank)) - 1];
}

export function percentiles(durations: readonly number[]): Percentiles {
  const sorted = [...durations].sort((a, b) => a - b);

  return {
    p50: nearestRank(sorted, 50),
    p75: nearestRank(sorted, 75),
    p95: nearestRank(sorted, 95),
    p99: nearestRank(sorted, 99),
  };
}

/** The journey a metric belongs to: its name up to the first colon ("app-launch:interactive" → "app-launch"). */
export function journeyOf(metricName: string): string {
  const colon = metricName.indexOf(':');
  return colon === -1 ? metricName : metricName.slice(0, colon);
}

const ms = (value: number) => `${value.toFixed(2)}ms`;

/** A plain-text table of count, mean and percentiles per journey, in first-seen order. */
export function formatReport(metrics: ReadonlyArray<{ name: string; duration: number }>): string {
  const byJourney = new Map<string, number[]>();

  for (const metric of metrics) {
    const journey = journeyOf(metric.name);
    const durations = byJourney.get(journey) ?? [];
    durations.push(metric.duration);
    byJourney.set(journey, durations);
  }

  const sections = [...byJourney].map(([journey, durations]) => {
    const mean = durations.reduce((sum, value) => sum + value, 0) / durations.length;
    const { p50, p75, p95, p99 } = percentiles(durations);

    return [
      `${journey}:`,
      `  Count: ${durations.length}`,
      `  Average: ${ms(mean)}`,
      `  p50: ${ms(p50)}`,
      `  p75: ${ms(p75)}`,
      `  p95: ${ms(p95)}`,
      `  p99: ${ms(p99)}`,
    ].join('\n');
  });

  return ['=== Performance Report ===', ...sections].join('\n\n') + '\n';
}
