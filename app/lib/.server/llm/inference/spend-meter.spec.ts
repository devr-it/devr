import { describe, expect, it } from 'vitest';
import { createSpendMeter } from './spend-meter';

const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0) =>
  ({
    inputTokens: input,
    outputTokens: output,
    totalTokens: input + output,
    inputTokenDetails: {
      noCacheTokens: input - cacheRead - cacheWrite,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
    },
  }) as never;

const base = { provider: 'Anthropic', model: 'claude-opus-5-5', userId: 'u1', project: 'p1' };

describe('spend meter', () => {
  it('prices each call, side calls on their own model, and keeps rows without content', () => {
    const meter = createSpendMeter({ ...base, priorUsd: 0, perBuildUsd: 3 });

    meter.add('summary', usage(1_000_000, 0), { model: 'claude-haiku-5-5' });
    meter.add('build', usage(100_000, 2_000, 80_000, 15_000));

    expect(meter.usageFields().usd).toBeCloseTo(0.1 + 0.151, 6);

    const rows = meter.take();
    expect(rows.map((row) => [row.task, row.model])).toEqual([
      ['summary', 'claude-haiku-5-5'],
      ['build', 'claude-opus-5-5'],
    ]);
    expect(rows[1]).toMatchObject({ userId: 'u1', project: 'p1', provider: 'Anthropic' });
    expect(Object.keys(rows[1].tokens).sort()).toEqual(['cacheRead', 'cacheWrite', 'input', 'output']);
    expect(meter.take()).toEqual([]);
  });

  it('also says the edition’s units when it has them', () => {
    const meter = createSpendMeter({ ...base, priorUsd: 0, perBuildUsd: 3, units: (usd) => usd * 200 });
    meter.add('build', usage(100_000, 0));

    expect(meter.usageFields()).toMatchObject({ usd: 0.4, units: 80 });
  });

  it('leaves the amount out and counts tokens when the model has no known price', () => {
    const meter = createSpendMeter({ ...base, provider: 'OpenAI', model: 'gpt-99', priorUsd: 0, perBuildUsd: 3 });
    meter.add('build', usage(1000, 500));

    expect(meter.usageFields()).toEqual({ unpricedTokens: 1500 });
    expect(meter.overBuildLimit()).toBe(false);
  });

  it('stops the request after the step that passes the per-build limit', () => {
    const meter = createSpendMeter({ ...base, priorUsd: 2.5, perBuildUsd: 3 });

    // 100k fresh input on Opus 5.5 = $0.40 per step.
    const step = { usage: usage(100_000, 0) };

    expect(meter.stopAtBuildLimit({ steps: [step] })).toBe(false);
    expect(meter.stopAtBuildLimit({ steps: [step, step] })).toBe(true);
  });

  it('counts a finished step once, whether it was already added or not', () => {
    const meter = createSpendMeter({ ...base, priorUsd: 0, perBuildUsd: 0.7 });
    const first = { usage: usage(100_000, 0) };
    const second = { usage: usage(100_000, 0) };

    // The chat adds each step as it ends; the stop conditions then see all steps.
    meter.add('build', first.usage);
    expect(meter.requestUsdWith([first])).toBeCloseTo(0.4, 6);
    expect(meter.stopAtBuildLimit({ steps: [first] })).toBe(false);
    expect(meter.requestUsdWith([first, second])).toBeCloseTo(0.8, 6);
    expect(meter.stopAtBuildLimit({ steps: [first, second] })).toBe(true);
  });

  it('keeps rows that could not be written for the next flush', () => {
    const meter = createSpendMeter({ ...base, priorUsd: 0, perBuildUsd: null });
    meter.add('build', usage(1000, 10));

    const rows = meter.take();
    meter.restore(rows);
    meter.add('build', usage(2000, 10));

    const again = meter.take();
    expect(again[0]).toBe(rows[0]);
    expect(again.map((row) => row.tokens.input)).toEqual([1000, 2000]);
  });

  it('counts what was spent earlier in the build and in this request', () => {
    const meter = createSpendMeter({ ...base, priorUsd: 2.9, perBuildUsd: 3 });

    expect(meter.overBuildLimit()).toBe(false);
    meter.add('build', usage(50_000, 0));
    expect(meter.buildUsd()).toBeCloseTo(3.1, 6);
    expect(meter.overBuildLimit()).toBe(true);
  });

  it('never stops when there is no per-build limit', () => {
    const meter = createSpendMeter({ ...base, priorUsd: 100, perBuildUsd: null });

    expect(meter.stopAtBuildLimit({ steps: [{ usage: usage(1_000_000, 1_000_000) }] })).toBe(false);
    expect(meter.overBuildLimit()).toBe(false);
  });
});
