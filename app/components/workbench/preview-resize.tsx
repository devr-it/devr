import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import {
  DEFAULT_WIDTH_PERCENT,
  dragWidthPercent,
  firstMeasured,
  PREVIEW_SCREEN_SELECTOR,
  widthInPixels,
  type ResizeEdge,
} from './preview-resize-model';

export { PREVIEW_SCREEN_ATTRIBUTE } from './preview-resize-model';

/*
 * The width the screen's percentage is relative to: the content box of the
 * element holding the screen (marked with data-preview-screen). Falls back to
 * the preview, then the window, before layout has happened.
 */
function measureTrack(root: HTMLElement | null): number {
  const track = root?.querySelector<HTMLElement>(PREVIEW_SCREEN_SELECTOR)?.parentElement;

  let content: number | undefined;

  if (track) {
    const style = window.getComputedStyle(track);
    content = track.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  }

  return firstMeasured(content, root?.clientWidth, window.innerWidth);
}

interface Drag {
  edge: ResizeEdge;
  pointerId: number;
  startX: number;
  startPercent: number;
  trackWidth: number;
  handle: HTMLElement;
}

/** While dragging, the whole page shows the resize cursor and text cannot be selected by accident. */
function setDragCursor(dragging: boolean) {
  Object.assign(
    document.body.style,
    dragging ? { userSelect: 'none', cursor: 'ew-resize' } : { userSelect: '', cursor: '' },
  );
}

/*
 * Drag handles for the resizable preview screen. The hook only keeps the
 * percentage; the screen renders it as its width, so nothing here writes to
 * the DOM and no other element can be resized by mistake.
 */
export function usePreviewResize(rootRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [widthPercent, setWidthPercent] = useState(DEFAULT_WIDTH_PERCENT);
  const [currentWidth, setCurrentWidth] = useState(0);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);

  const startResizing = useCallback(
    (e: PointerEvent<HTMLDivElement>, edge: ResizeEdge) => {
      if (enabled) {
        const handle = e.currentTarget;
        handle.setPointerCapture?.(e.pointerId);

        const trackWidth = measureTrack(rootRef.current);
        drag.current = {
          edge,
          handle,
          trackWidth,
          pointerId: e.pointerId,
          startX: e.clientX,
          startPercent: widthPercent,
        };
        setDragCursor(true);
        setDragging(true);
      }
    },
    [rootRef, enabled, widthPercent],
  );

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const finish = () => {
      const held = drag.current;
      drag.current = null;

      if (held === null) {
        return;
      }

      if (held.handle.hasPointerCapture?.(held.pointerId)) {
        held.handle.releasePointerCapture(held.pointerId);
      }

      setDragCursor(false);
      setDragging(false);
    };

    const ours = (e: globalThis.PointerEvent) => drag.current !== null && e.pointerId === drag.current.pointerId;

    const follow = (e: globalThis.PointerEvent) => {
      if (ours(e) && drag.current) {
        const next = dragWidthPercent({ ...drag.current, x: e.clientX });
        setWidthPercent(next);
        setCurrentWidth(widthInPixels(drag.current.trackWidth, next));
      }
    };

    const release = (e: globalThis.PointerEvent) => ours(e) && finish();

    const listeners = [
      ['pointermove', follow],
      ['pointerup', release],
      ['pointercancel', release],
    ] as const;

    listeners.forEach(([type, fn]) => document.addEventListener(type, fn));

    return () => {
      listeners.forEach(([type, fn]) => document.removeEventListener(type, fn));
      finish();
    };
  }, [enabled]);

  // Keep the pixel label right when the window or the workbench split changes size.
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const remeasure = () => setCurrentWidth(widthInPixels(measureTrack(rootRef.current), widthPercent));
    remeasure();
    window.addEventListener('resize', remeasure);

    const root = rootRef.current;
    const watcher = root && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(remeasure) : null;
    watcher?.observe(root!);

    return () => {
      window.removeEventListener('resize', remeasure);
      watcher?.disconnect();
    };
  }, [rootRef, enabled, widthPercent]);

  return { widthPercent, currentWidth, startResizing, isResizing: dragging };
}

/* A pill just outside the device screen's edge, so it never covers the app. */
export function ResizeHandle({
  side,
  startResizing,
}: {
  side: ResizeEdge;
  startResizing: (event: PointerEvent<HTMLDivElement>, side: ResizeEdge) => void;
}) {
  return (
    <div
      className={`resize-handle-${side} group absolute top-0 z-10 flex h-full w-5 cursor-ew-resize select-none items-center justify-center`}
      style={{ [side]: '-20px', touchAction: 'none' }}
      onPointerDown={(e) => startResizing(e, side)}
      title={'Drag to resize width'}
    >
      <div className="h-14 w-1.5 rounded-full bg-devr-elements-borderColor transition-colors group-hover:bg-devr-elements-textTertiary" />
    </div>
  );
}
