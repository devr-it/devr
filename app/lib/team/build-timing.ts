import { z } from 'zod';

/*
 * How long a build feels: from the person's request to the first file, to the
 * preview showing the app, and to the end of the build. The browser measures
 * these per request and sends numbers only (no text, no names, no ids) to
 * /api/telemetry; admins see the median and 90th percentile in Settings.
 */

const MAX_MS = 6 * 60 * 60 * 1000;

const duration = z.number().int().min(0).max(MAX_MS);

export const buildTimingSchema = z.object({
  firstFileMs: duration.nullable(),
  previewMs: duration.nullable(),
  doneMs: duration,
  firstBuild: z.boolean(),
});

export type BuildTiming = z.infer<typeof buildTimingSchema>;

export const TIMING_METRICS = [
  { key: 'firstFileMs', label: 'Request to first file' },
  { key: 'previewMs', label: 'Request to app in the preview' },
  { key: 'doneMs', label: 'Request to build finished' },
] as const;

export type TimingMetric = (typeof TIMING_METRICS)[number]['key'];

/** One request being timed in the browser. */
export class BuildTimer {
  #startedAt: number | null = null;
  #firstFileAt: number | null = null;
  #previewAt: number | null = null;
  #firstBuild = false;

  /** A request was sent. `previewLive` says whether the app was already showing (then it is not timed). */
  start(now: number, options: { previewLive: boolean; firstBuild: boolean }) {
    this.#startedAt = now;
    this.#firstFileAt = null;
    this.#previewAt = options.previewLive ? -1 : null;
    this.#firstBuild = options.firstBuild;
  }

  get running() {
    return this.#startedAt !== null;
  }

  get hasFirstFile() {
    return this.#firstFileAt !== null;
  }

  fileWritten(now: number) {
    if (this.#startedAt !== null && this.#firstFileAt === null) {
      this.#firstFileAt = now;
    }
  }

  previewLive(now: number) {
    if (this.#startedAt !== null && this.#previewAt === null) {
      this.#previewAt = now;
    }
  }

  /** The request finished: its timing, or null when nothing was being timed. */
  finish(now: number): BuildTiming | null {
    const startedAt = this.#startedAt;

    if (startedAt === null) {
      return null;
    }

    this.#startedAt = null;

    const since = (at: number | null) =>
      at === null || at < 0 ? null : Math.min(MAX_MS, Math.max(0, Math.round(at - startedAt)));

    return {
      firstFileMs: since(this.#firstFileAt),
      previewMs: since(this.#previewAt),
      doneMs: since(now) ?? 0,
      firstBuild: this.#firstBuild,
    };
  }

  cancel() {
    this.#startedAt = null;
  }
}

export interface TimingSummary {
  count: number;
  median: number | null;
  p90: number | null;
}

/** Nearest-rank percentile of the values (0 < p <= 1). */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) {
    return null;
  }

  const rank = Math.max(1, Math.ceil(p * sorted.length));

  return sorted[Math.min(sorted.length, rank) - 1];
}

export function summarize(values: Array<number | null | undefined>): TimingSummary {
  const sorted = values
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .sort((a, b) => a - b);

  return { count: sorted.length, median: percentile(sorted, 0.5), p90: percentile(sorted, 0.9) };
}

/** "45 s", "3 min 20 s", "1 h 5 min": short and readable for people. */
export function formatDuration(ms: number | null): string {
  if (ms === null) {
    return '—';
  }

  const seconds = Math.round(ms / 1000);

  if (seconds < 60) {
    return `${seconds} s`;
  }

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) {
    const rest = seconds % 60;
    return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
  }

  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
