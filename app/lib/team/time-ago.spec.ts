import { describe, expect, it } from 'vitest';
import { stableDate, stableDateTime, timeAgo } from './time-ago';

const now = Date.parse('2026-12-15T12:00:00Z');
const before = (ms: number) => new Date(now - ms).toISOString();

describe('timeAgo', () => {
  it('counts minutes, hours and days', () => {
    expect(timeAgo(before(10_000), now)).toBe('just now');
    expect(timeAgo(before(5 * 60_000), now)).toBe('5 min ago');
    expect(timeAgo(before(3 * 3_600_000), now)).toBe('3 h ago');
    expect(timeAgo(before(40 * 86_400_000), now)).toBe('40 d ago');
  });

  it('switches to a date after the given age', () => {
    expect(timeAgo(before(40 * 86_400_000), now, { dateAfterDays: 30 })).toBe(
      new Date(now - 40 * 86_400_000).toLocaleDateString(),
    );
    expect(timeAgo(before(2 * 86_400_000), now, { dateAfterHours: 24 })).toBe(
      new Date(now - 2 * 86_400_000).toLocaleDateString(),
    );
    expect(timeAgo(before(29 * 86_400_000), now, { dateAfterDays: 30 })).toBe('29 d ago');
  });
});

describe('stable dates (the same on the server and in every browser)', () => {
  it('ignore the time zone and language', () => {
    expect(stableDate('2026-09-16T23:30:00Z')).toBe('Sep 16, 2026');
    expect(stableDateTime('2026-09-16T23:30:00Z')).toBe('Sep 16, 2026, 11:30 PM UTC');
  });

  it('give an empty string for an invalid date', () => {
    expect(stableDate('nope')).toBe('');
  });
});
