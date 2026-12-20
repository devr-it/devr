import { fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PREVIEW_SCREEN_ATTRIBUTE, ResizeHandle, usePreviewResize } from './preview-resize';

const HANDLE_TITLE = 'Drag to resize width';

function DeviceStage(props: { enabled?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const drag = usePreviewResize(root, props.enabled ?? true);
  const marker = { [PREVIEW_SCREEN_ATTRIBUTE]: '' };

  return (
    <div ref={root}>
      {/* A sized sibling that the hook has no business resizing. */}
      <div data-testid="bystander" style={{ width: '120px' }} />
      <div data-testid="track">
        <div data-testid="screen" {...marker} style={{ width: `${drag.widthPercent}%` }}>
          <output data-testid="readout">{drag.isResizing ? `${drag.currentWidth}px` : 'idle'}</output>
          {(['left', 'right'] as const).map((side) => (
            <ResizeHandle key={side} side={side} startResizing={drag.startResizing} />
          ))}
        </div>
      </div>
    </div>
  );
}

const widthOf = (testId: string) => screen.getByTestId(testId).style.width;

function setTrackWidth(px: number) {
  Object.defineProperty(screen.getByTestId('track'), 'clientWidth', { configurable: true, value: px });
}

/** Handles in DOM order (left, right), each with pointer capture spies attached. */
function grabHandles() {
  return screen.getAllByTitle(HANDLE_TITLE).map((element) => {
    const spies = { grab: vi.fn(), letGo: vi.fn() };
    Object.assign(element, {
      setPointerCapture: spies.grab,
      releasePointerCapture: spies.letGo,
      hasPointerCapture: () => true,
    });

    return { element, ...spies };
  });
}

describe('dragging the device preview edges', () => {
  it('resizes only the marked screen, as a share of its track', () => {
    render(<DeviceStage />);
    setTrackWidth(1000);

    const [, rightEdge] = grabHandles();
    fireEvent.pointerDown(rightEdge.element, { pointerId: 3, clientX: 600 });

    expect(rightEdge.grab).toHaveBeenLastCalledWith(3);
    expect(document.body.style.cursor).toBe('ew-resize');

    fireEvent.pointerMove(document, { pointerId: 3, clientX: 662.5 });

    expect(widthOf('screen')).toBe('50%');
    expect(screen.getByTestId('readout').textContent).toBe('500px');
    expect(widthOf('bystander')).toBe('120px');
  });

  it('follows only the pointer that started the drag; the left edge narrows when pulled in', () => {
    render(<DeviceStage />);
    setTrackWidth(1000);

    const [leftEdge] = grabHandles();
    fireEvent.pointerDown(leftEdge.element, { pointerId: 1, clientX: 300 });

    fireEvent.pointerMove(document, { pointerId: 2, clientX: 0 });
    expect(widthOf('screen')).toBe('37.5%');

    fireEvent.pointerMove(document, { pointerId: 1, clientX: 350 });
    expect(widthOf('screen')).toBe('27.5%');
  });

  it('cleans up after a cancelled drag', () => {
    render(<DeviceStage />);

    const [, rightEdge] = grabHandles();
    fireEvent.pointerDown(rightEdge.element, { pointerId: 7, clientX: 0 });
    fireEvent.pointerCancel(document, { pointerId: 7 });

    expect(rightEdge.letGo).toHaveBeenLastCalledWith(7);
    expect(document.body.style.cursor + document.body.style.userSelect).toBe('');
    expect(screen.getByTestId('readout').textContent).toBe('idle');

    // The same handle element is still mounted.
    expect(screen.getAllByTitle(HANDLE_TITLE)[1]).toBe(rightEdge.element);
  });

  it('is inert when device mode is off', () => {
    render(<DeviceStage enabled={false} />);

    const [, rightEdge] = grabHandles();
    fireEvent.pointerDown(rightEdge.element, { pointerId: 1, clientX: 0 });
    fireEvent.pointerMove(document, { pointerId: 1, clientX: 500 });

    expect(rightEdge.grab).not.toHaveBeenCalled();
    expect(widthOf('screen')).toBe('37.5%');
  });
});
