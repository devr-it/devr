import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { progressSteps } from './progress-list';
import type { ProgressAnnotation } from '~/types/context';

const report = (label: string, status: ProgressAnnotation['status'], order: number, message = label) =>
  ({ type: 'progress', label, status, order, message }) as ProgressAnnotation;

describe('progressSteps', () => {
  it('is empty without reports', () => {
    expect(progressSteps(undefined)).toEqual([]);
    expect(progressSteps([])).toEqual([]);
  });

  it('keeps the latest report per label, sorted by order', () => {
    expect(
      progressSteps([
        report('response', 'in-progress', 3, 'Writing'),
        report('summary', 'in-progress', 1, 'Summarising'),
        report('summary', 'in-progress', 1, 'Still summarising'),
        report('context', 'in-progress', 2),
      ]).map((step) => step.message),
    ).toEqual(['Still summarising', 'context', 'Writing']);
  });

  it('never moves a complete step back to in progress', () => {
    const steps = progressSteps([report('a', 'complete', 1, 'Done'), report('a', 'in-progress', 1, 'Again')]);

    expect(steps).toEqual([report('a', 'complete', 1, 'Done')]);
  });

  it('gives exactly one step per distinct label', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            label: fc.constantFrom('a', 'b', 'c', 'd'),
            status: fc.constantFrom('in-progress' as const, 'complete' as const),
            order: fc.integer({ min: 0, max: 5 }),
          }),
        ),
        (items) => {
          const steps = progressSteps(items.map((item) => report(item.label, item.status, item.order)));

          expect(steps.map((step) => step.label).sort()).toEqual([...new Set(items.map((item) => item.label))].sort());
          expect(steps.map((step) => step.order)).toEqual([...steps.map((step) => step.order)].sort((x, y) => x - y));
        },
      ),
    );
  });
});
