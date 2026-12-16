import { describe, expect, it } from 'vitest';
import { formatReport, journeyOf, nearestRank, percentiles } from './metrics-report';

describe('percentiles', () => {
  it('uses nearest rank', () => {
    const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(nearestRank(sorted, 50)).toBe(5);
    expect(nearestRank(sorted, 95)).toBe(10);
    expect(nearestRank(sorted, 0)).toBe(1);
    expect(nearestRank([], 50)).toBe(0);
  });

  it('sorts before ranking and leaves the input alone', () => {
    const input = [30, 10, 20];
    expect(percentiles(input)).toEqual({ p50: 20, p75: 30, p95: 30, p99: 30 });
    expect(input).toEqual([30, 10, 20]);
    expect(percentiles([])).toEqual({ p50: 0, p75: 0, p95: 0, p99: 0 });
  });
});

describe('formatReport', () => {
  it('groups metrics by journey', () => {
    expect(journeyOf('app-launch:interactive')).toBe('app-launch');
    expect(journeyOf('plain')).toBe('plain');

    const report = formatReport([
      { name: 'app-launch:interactive', duration: 100 },
      { name: 'web-vitals:lcp', duration: 50 },
      { name: 'app-launch:interactive', duration: 300 },
    ]);

    expect(report).toBe(
      [
        '=== Performance Report ===',
        '',
        'app-launch:',
        '  Count: 2',
        '  Average: 200.00ms',
        '  p50: 100.00ms',
        '  p75: 300.00ms',
        '  p95: 300.00ms',
        '  p99: 300.00ms',
        '',
        'web-vitals:',
        '  Count: 1',
        '  Average: 50.00ms',
        '  p50: 50.00ms',
        '  p75: 50.00ms',
        '  p95: 50.00ms',
        '  p99: 50.00ms',
        '',
      ].join('\n'),
    );
  });

  it('is just the heading without metrics', () => {
    expect(formatReport([])).toBe('=== Performance Report ===\n');
  });
});
