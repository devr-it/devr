import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { areaBetween, attachToChat, frameSourceArea, isUsableArea, MIN_SELECTION_PX } from './screenshot-area';

const point = fc.record({ x: fc.integer({ min: -500, max: 2000 }), y: fc.integer({ min: -500, max: 2000 }) });

describe('areaBetween', () => {
  it('is the same rectangle whichever corner the drag started from', () => {
    fc.assert(
      fc.property(point, point, (a, b) => {
        const area = areaBetween(a, b);

        expect(areaBetween(b, a)).toEqual(area);
        expect(area.width).toBeGreaterThanOrEqual(0);
        expect(area.height).toBeGreaterThanOrEqual(0);
        expect(area.left + area.width).toBe(Math.max(a.x, b.x));
        expect(area.top + area.height).toBe(Math.max(a.y, b.y));
      }),
    );
  });
});

describe('isUsableArea', () => {
  it('ignores clicks and slivers', () => {
    expect(isUsableArea(areaBetween({ x: 5, y: 5 }, { x: 5, y: 5 }))).toBe(false);
    expect(isUsableArea({ left: 0, top: 0, width: 200, height: MIN_SELECTION_PX - 1 })).toBe(false);
    expect(isUsableArea({ left: 0, top: 0, width: MIN_SELECTION_PX, height: MIN_SELECTION_PX })).toBe(true);
  });
});

describe('frameSourceArea', () => {
  const geometry = {
    container: { left: 100, top: 50 },
    scroll: { x: 0, y: 0 },
    viewport: { width: 1000, height: 800 },
    frame: { width: 1000, height: 800 },
  };

  it('maps overlay pixels to frame pixels with the fixed chrome nudge', () => {
    expect(frameSourceArea({ left: 10, top: 20, width: 300, height: 200 }, geometry)).toEqual({
      left: 100 + 10 - 9,
      top: 50 + 20 + 26,
      width: 300,
      height: 200,
    });
  });

  it('scales with the captured frame and includes scrolling', () => {
    const retina = { ...geometry, scroll: { x: 5, y: 7 }, frame: { width: 2000, height: 1600 } };

    expect(frameSourceArea({ left: 0, top: 0, width: 150, height: 75 }, retina)).toEqual({
      left: (100 + 5 - 9) * 2,
      top: (50 + 7 + 26) * 2,
      width: 300,
      height: 150,
    });
  });
});

describe('attachToChat', () => {
  const file = new File(['png'], 'screenshot.png', { type: 'image/png' });

  it('appends to the attachments the chat input published', () => {
    const existing = new File(['a'], 'a.png');

    const host = {
      __DEVR_SET_UPLOADED_FILES__: vi.fn(),
      __DEVR_SET_IMAGE_DATA_LIST__: vi.fn(),
      __DEVR_UPLOADED_FILES__: [existing],
      __DEVR_IMAGE_DATA_LIST__: ['data:a'],
    };

    expect(attachToChat(file, 'data:new', host)).toBe(true);
    expect(host.__DEVR_SET_UPLOADED_FILES__).toHaveBeenCalledWith([existing, file]);
    expect(host.__DEVR_SET_IMAGE_DATA_LIST__).toHaveBeenCalledWith(['data:a', 'data:new']);
  });

  it('starts empty lists when none were published', () => {
    const host = { __DEVR_SET_UPLOADED_FILES__: vi.fn(), __DEVR_SET_IMAGE_DATA_LIST__: vi.fn() };

    expect(attachToChat(file, 'data:new', host)).toBe(true);
    expect(host.__DEVR_SET_UPLOADED_FILES__).toHaveBeenCalledWith([file]);
    expect(host.__DEVR_SET_IMAGE_DATA_LIST__).toHaveBeenCalledWith(['data:new']);
  });

  it('reports false when no chat input is listening', () => {
    expect(attachToChat(file, 'data:new', {})).toBe(false);
    expect(attachToChat(file, 'data:new', { __DEVR_SET_UPLOADED_FILES__: vi.fn() })).toBe(false);
  });
});
