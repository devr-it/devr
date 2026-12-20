import { describe, expect, it } from 'vitest';
import { BuildTimer, buildTimingSchema, formatDuration, percentile, summarize } from './build-timing';
import { timingReport } from '~/lib/.server/team/telemetry';

describe('build timer', () => {
  it('measures request to first file, to preview and to done', () => {
    const timer = new BuildTimer();
    timer.start(1000, { previewLive: false, firstBuild: true });
    timer.fileWritten(31_000);
    timer.fileWritten(50_000);
    timer.previewLive(91_000);
    timer.previewLive(95_000);

    expect(timer.finish(601_000)).toEqual({
      firstFileMs: 30_000,
      previewMs: 90_000,
      doneMs: 600_000,
      firstBuild: true,
    });
    expect(timer.running).toBe(false);
    expect(timer.finish(700_000)).toBeNull();
  });

  it('does not time a preview that was already live, nor a cancelled request', () => {
    const timer = new BuildTimer();
    timer.start(0, { previewLive: true, firstBuild: false });
    timer.previewLive(5000);
    expect(timer.finish(10_000)).toEqual({ firstFileMs: null, previewMs: null, doneMs: 10_000, firstBuild: false });

    timer.start(0, { previewLive: false, firstBuild: false });
    timer.cancel();
    expect(timer.finish(10_000)).toBeNull();
  });

  it('accepts numbers only', () => {
    expect(buildTimingSchema.safeParse({ firstFileMs: 1, previewMs: null, doneMs: 3, firstBuild: true }).success).toBe(
      true,
    );
    expect(
      buildTimingSchema.safeParse({ firstFileMs: 1, previewMs: null, doneMs: 3, firstBuild: true, name: 'x' }).data,
    ).not.toHaveProperty('name');
    expect(buildTimingSchema.safeParse({ firstFileMs: -1, previewMs: null, doneMs: 3, firstBuild: true }).success).toBe(
      false,
    );
    expect(
      buildTimingSchema.safeParse({ firstFileMs: 'a', previewMs: null, doneMs: 3, firstBuild: true }).success,
    ).toBe(false);
  });
});

describe('timing summary', () => {
  it('gives the median and the 90th percentile, skipping missing values', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(summarize([5, 1, 3, null, 2, 4])).toEqual({ count: 5, median: 3, p90: 5 });
    expect(summarize(Array.from({ length: 10 }, (_, index) => (index + 1) * 1000))).toEqual({
      count: 10,
      median: 5000,
      p90: 9000,
    });
  });

  it('reports every build and first builds separately', () => {
    const report = timingReport([
      { first_file_ms: 10_000, preview_ms: 60_000, done_ms: 300_000, first_build: true },
      { first_file_ms: 20_000, preview_ms: null, done_ms: 100_000, first_build: false },
    ]);
    expect(report.all.doneMs).toEqual({ count: 2, median: 100_000, p90: 300_000 });
    expect(report.all.previewMs.count).toBe(1);
    expect(report.firstBuild.firstFileMs).toEqual({ count: 1, median: 10_000, p90: 10_000 });
  });

  it('formats durations for people', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(45_000)).toBe('45 s');
    expect(formatDuration(200_000)).toBe('3 min 20 s');
    expect(formatDuration(120_000)).toBe('2 min');
    expect(formatDuration(3_900_000)).toBe('1 h 5 min');
  });
});
