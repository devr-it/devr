import { describe, expect, it } from 'vitest';
import { nowPrompt, validTimeZone } from './now';

describe('nowPrompt', () => {
  it('gives the local date, rounded time and quarter', () => {
    const text = nowPrompt('Africa/Cairo', new Date('2026-12-14T18:52:10Z'));

    expect(text).toContain('Today is Monday, 14 December 2026');
    expect(text).toContain('about 20:45 (Africa/Cairo)');
    expect(text).toContain('Q4 2026');
  });

  it('crosses midnight in the person’s time zone and falls back to UTC', () => {
    expect(nowPrompt('Asia/Tokyo', new Date('2026-12-31T16:00:00Z'))).toContain('Q1 2027');
    expect(validTimeZone('Not/AZone')).toBe('UTC');
    expect(validTimeZone(42)).toBe('UTC');
    expect(nowPrompt(undefined, new Date('2026-03-01T00:00:00Z'))).toContain('(UTC)');
  });
});
