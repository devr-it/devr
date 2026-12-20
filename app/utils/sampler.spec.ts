import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSampler } from './sampler';

describe('createSampler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs the first call at once', () => {
    const seen: number[] = [];
    const sampled = createSampler((n: number) => seen.push(n), 100);

    sampled(1);

    expect(seen).toEqual([1]);
  });

  it('drops calls inside the window but runs the latest one when it closes', () => {
    const seen: number[] = [];
    const sampled = createSampler((n: number) => seen.push(n), 100);

    sampled(1);
    vi.advanceTimersByTime(20);
    sampled(2);
    sampled(3);
    expect(seen).toEqual([1]);

    vi.advanceTimersByTime(79);
    expect(seen).toEqual([1]);

    vi.advanceTimersByTime(1);
    expect(seen).toEqual([1, 3]);

    vi.advanceTimersByTime(1_000);
    expect(seen).toEqual([1, 3]);
  });

  it('starts a fresh window after the trailing run', () => {
    const seen: number[] = [];
    const sampled = createSampler((n: number) => seen.push(n), 100);

    sampled(1);
    sampled(2);
    vi.advanceTimersByTime(100);
    expect(seen).toEqual([1, 2]);

    sampled(3);
    expect(seen).toEqual([1, 2]);

    vi.advanceTimersByTime(100);
    expect(seen).toEqual([1, 2, 3]);

    vi.advanceTimersByTime(150);
    sampled(4);
    expect(seen).toEqual([1, 2, 3, 4]);
  });

  it('keeps `this` for both immediate and trailing calls', () => {
    const owners: unknown[] = [];

    const owner = {
      run: createSampler(function (this: unknown) {
        owners.push(this);
      }, 50),
    };

    owner.run();
    owner.run();
    vi.advanceTimersByTime(50);

    expect(owners).toEqual([owner, owner]);
  });
});
