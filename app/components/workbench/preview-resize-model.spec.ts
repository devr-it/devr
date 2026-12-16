import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  clampWidthPercent,
  DEFAULT_WIDTH_PERCENT,
  dragWidthPercent,
  firstMeasured,
  MAX_WIDTH_PERCENT,
  MIN_WIDTH_PERCENT,
  widthInPixels,
} from './preview-resize-model';

describe('preview resize arithmetic', () => {
  it('keeps the dragged edge under the pointer of a centred screen', () => {
    // 100px outward on a 1000px track: each side grows 100px, so the width grows 20%.
    expect(dragWidthPercent({ edge: 'right', startPercent: 40, startX: 500, x: 600, trackWidth: 1000 })).toBe(60);
    expect(dragWidthPercent({ edge: 'left', startPercent: 40, startX: 500, x: 400, trackWidth: 1000 })).toBe(60);
    expect(dragWidthPercent({ edge: 'left', startPercent: 40, startX: 500, x: 550, trackWidth: 1000 })).toBe(30);
  });

  it('always stays within the allowed range', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('left' as const, 'right' as const),
        fc.double({ min: -50, max: 150, noNaN: true }),
        fc.integer({ min: -5000, max: 5000 }),
        fc.integer({ min: 0, max: 4000 }),
        (edge, startPercent, x, trackWidth) => {
          const percent = dragWidthPercent({ edge, startPercent, startX: 0, x, trackWidth });

          expect(percent).toBeGreaterThanOrEqual(MIN_WIDTH_PERCENT);
          expect(percent).toBeLessThanOrEqual(MAX_WIDTH_PERCENT);
        },
      ),
    );
  });

  it('does not move when the track has no width yet', () => {
    expect(dragWidthPercent({ edge: 'right', startPercent: 50, startX: 0, x: 300, trackWidth: 0 })).toBe(50);
  });

  it('clamps and recovers from non-numbers', () => {
    expect(clampWidthPercent(5)).toBe(MIN_WIDTH_PERCENT);
    expect(clampWidthPercent(95)).toBe(MAX_WIDTH_PERCENT);
    expect(clampWidthPercent(Number.NaN)).toBe(DEFAULT_WIDTH_PERCENT);
  });

  it('converts to pixels and picks the first measured width', () => {
    expect(widthInPixels(800, 37.5)).toBe(300);
    expect(widthInPixels(0, 50)).toBe(0);
    expect(firstMeasured(undefined, 0, 640, 900)).toBe(640);
    expect(firstMeasured(undefined, -1)).toBe(0);
  });
});
