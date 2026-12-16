import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createFixedWindowLimiter } from './fixed-window';

describe('fixed-window limiter', () => {
  it('allows the limit per key and window, then says when to retry', () => {
    const limiter = createFixedWindowLimiter({ limit: 2, windowMs: 60_000 });

    expect(limiter.take('a', 0)).toEqual({ allowed: true });
    expect(limiter.take('a', 1_000)).toEqual({ allowed: true });
    expect(limiter.take('a', 1_500)).toEqual({ allowed: false, retryAfterSeconds: 59 });
    expect(limiter.take('b', 1_500)).toEqual({ allowed: true });
    expect(limiter.take('a', 60_000)).toEqual({ allowed: true });
  });

  it('never asks for less than a second', () => {
    const limiter = createFixedWindowLimiter({ limit: 1, windowMs: 100 });
    limiter.take('a', 0);

    expect(limiter.take('a', 99)).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it('drops expired windows once the table is large', () => {
    const limiter = createFixedWindowLimiter({ limit: 1, windowMs: 10, sweepAbove: 3 });

    for (const key of ['a', 'b', 'c', 'd']) {
      limiter.take(key, 0);
    }

    expect(limiter.size).toBe(4);
    limiter.take('e', 50);
    expect(limiter.size).toBe(1);
  });

  it('never allows more than the limit inside one window (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), fc.array(fc.integer({ min: 0, max: 999 })), (limit, times) => {
        const limiter = createFixedWindowLimiter({ limit, windowMs: 1_000 });
        const allowed = [...times].sort((a, b) => a - b).filter((time) => limiter.take('k', time).allowed);

        expect(allowed.length).toBeLessThanOrEqual(limit);
      }),
    );
  });
});
