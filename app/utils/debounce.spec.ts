import * as fc from 'fast-check';
import * as vt from 'vitest';
import { debounce as settle } from './debounce';

const { it, expect, describe, vi } = vt;

/** A debounced recorder: `calls` holds the argument lists the wrapped function actually saw. */
function recorder(waitMs: number) {
  const calls: unknown[][] = [];

  const trigger = settle((...args: unknown[]) => {
    calls.push(args);
    return calls.length;
  }, waitMs);

  return { calls, trigger };
}

const tick = (ms: number) => vi.advanceTimersByTime(ms);

describe('settle (debounce)', () => {
  vt.beforeEach(() => vi.useFakeTimers());
  vt.afterEach(() => vi.useRealTimers());

  it('never invokes the target inside the calling turn', () => {
    const r = recorder(25);
    r.trigger('now');
    expect(r.calls).toEqual([]);
  });

  it('fires exactly when the wait elapses, not one millisecond sooner', () => {
    const r = recorder(25);
    r.trigger();
    tick(24);
    expect(r.calls).toHaveLength(0);
    tick(1);
    expect(r.calls).toHaveLength(1);
  });

  it('merges a burst of calls into one invocation carrying the final arguments', () => {
    const r = recorder(25);

    for (const word of ['alpha', 'beta', 'gamma', 'delta']) {
      r.trigger(word);
    }

    vi.runAllTimers();
    expect(r.calls).toEqual([['delta']]);
  });

  it('starts the countdown over on each new call', () => {
    const r = recorder(35);
    r.trigger();
    tick(20);
    r.trigger();
    tick(20);
    r.trigger();
    tick(34);
    expect(r.calls).toHaveLength(0);
    tick(1);
    expect(r.calls).toHaveLength(1);
  });

  it('stays silent for as long as calls keep arriving within the wait', () => {
    const r = recorder(40);

    let last = -1;

    for (let step = 0; step < 45; step += 1) {
      last = step;
      r.trigger(step);
      tick(39);
    }

    expect(r.calls).toHaveLength(0);
    tick(40);
    expect(r.calls).toEqual([[last]]);
  });

  it('runs once per burst when bursts are separated by a full wait', () => {
    const r = recorder(15);
    r.trigger('first');
    tick(15);
    r.trigger('second');
    tick(15);
    r.trigger('third');
    tick(15);
    expect(r.calls).toEqual([['first'], ['second'], ['third']]);
  });

  it('forwards all arguments untouched, keeping object identity', () => {
    const payload = { id: 'p' };
    const list = ['q'];
    const r = recorder(3);
    r.trigger(0, 'text', payload, list, null, undefined);
    vi.runAllTimers();
    expect(r.calls[0]).toEqual([0, 'text', payload, list, null, undefined]);
    expect(r.calls[0][2]).toBe(payload);
    expect(r.calls[0][3]).toBe(list);
  });

  it('gives the caller undefined even though the target returns a value', () => {
    const target = vi.fn(() => 'result');
    const wrapped = settle(target, 3);
    expect(wrapped()).toBeUndefined();
    vi.runAllTimers();
    expect(target).toHaveReturnedWith('result');
  });

  it('defers to the timer queue even with a zero wait', () => {
    const r = recorder(0);
    r.trigger();
    expect(r.calls).toHaveLength(0);
    tick(0);
    expect(r.calls).toHaveLength(1);
  });

  it('keeps one wrapper from cancelling another', () => {
    const left = recorder(12);
    const right = recorder(12);
    left.trigger('L1');
    right.trigger('R1');
    left.trigger('L2');
    vi.runAllTimers();
    expect(left.calls).toEqual([['L2']]);
    expect(right.calls).toEqual([['R1']]);
  });

  it('two wrappers around the same function each fire their own call', () => {
    const target = vi.fn();
    const a = settle(target, 8);
    const b = settle(target, 8);
    a('from-a');
    b('from-b');
    vi.runAllTimers();
    expect(target.mock.calls).toEqual([['from-a'], ['from-b']]);
  });

  it('invokes the target once per gap of at least the wait, plus one at the end', () => {
    const scenario = fc.tuple(
      fc.integer({ min: 1, max: 60 }),
      fc.array(fc.integer({ min: 0, max: 150 }), { minLength: 1, maxLength: 25 }),
    );

    fc.assert(
      fc.property(scenario, ([waitMs, pauses]) => {
        const r = recorder(waitMs);
        const settledGaps = pauses.slice(0, -1).filter((p) => p >= waitMs).length;

        pauses.forEach((pause, idx) => {
          r.trigger(idx);
          tick(pause);
        });
        tick(waitMs);

        expect(r.calls).toHaveLength(settledGaps + 1);
        expect(r.calls.at(-1)).toEqual([pauses.length - 1]);
      }),
    );
  });
});
