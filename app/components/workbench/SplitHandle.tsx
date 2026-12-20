import { useCallback, useEffect, useState } from 'react';
import { classNames } from '~/utils/classNames';

/*
 * Divider between the chat and the app panel. Drag (or use the arrow keys) to
 * share the space; double-click resets to the automatic width. The width is
 * kept per device in localStorage and applied before paint by root.tsx.
 */

export const CHAT_WIDTH_KEY = 'devr_chat_width';

const MIN_CHAT = 360;
const MIN_APP = 420;
const STEP = 24;

function railWidth() {
  return document.querySelector('nav[aria-label="Devr"]')?.getBoundingClientRect().width ?? 0;
}

function currentChatWidth() {
  return document.querySelector('[data-chat-column]')?.getBoundingClientRect().width ?? 0;
}

function clampWidth(width: number) {
  const max = window.innerWidth - railWidth() - MIN_APP;
  return Math.round(Math.max(MIN_CHAT, Math.min(width, max)));
}

function applyWidth(width: number | null) {
  const root = document.documentElement;

  if (width === null) {
    root.style.removeProperty('--chat-user-width');
  } else {
    root.style.setProperty('--chat-user-width', `${width}px`);
  }
}

function saveWidth(width: number | null) {
  try {
    if (width === null) {
      localStorage.removeItem(CHAT_WIDTH_KEY);
    } else {
      localStorage.setItem(CHAT_WIDTH_KEY, String(width));
    }
  } catch {
    // Private browsing: the width lasts for this page only.
  }
}

export function SplitHandle() {
  const [dragging, setDragging] = useState(false);
  const [width, setWidth] = useState(0);

  useEffect(() => setWidth(Math.round(currentChatWidth())), []);

  const set = useCallback((next: number) => {
    const clamped = clampWidth(next);
    applyWidth(clamped);
    setWidth(clamped);

    return clamped;
  }, []);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    document.documentElement.dataset.resizing = '';
    setDragging(true);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragging) {
      set(event.clientX - railWidth());
    }
  };

  const finish = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) {
      return;
    }

    event.currentTarget.releasePointerCapture(event.pointerId);
    delete document.documentElement.dataset.resizing;
    setDragging(false);
    saveWidth(clampWidth(event.clientX - railWidth()));
  };

  const reset = () => {
    applyWidth(null);
    saveWidth(null);
    requestAnimationFrame(() => setWidth(Math.round(currentChatWidth())));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const base = currentChatWidth();

    let next: number | null = null;

    if (event.key === 'ArrowLeft') {
      next = base - STEP;
    } else if (event.key === 'ArrowRight') {
      next = base + STEP;
    } else if (event.key === 'Home') {
      next = MIN_CHAT;
    } else if (event.key === 'End') {
      next = Number.POSITIVE_INFINITY;
    } else if (event.key === 'Enter' || event.key === 'Escape') {
      event.preventDefault();
      reset();

      return;
    }

    if (next !== null) {
      event.preventDefault();
      saveWidth(set(next));
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize chat and app panel"
      aria-valuenow={width}
      aria-valuemin={MIN_CHAT}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={reset}
      onKeyDown={onKeyDown}
      className="group absolute inset-y-0 left-0 z-10 flex w-4 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center outline-none"
    >
      <span
        className={classNames(
          'h-12 w-[4px] rounded-full transition-[background-color,height,opacity] duration-150',
          dragging
            ? 'h-20 bg-accent-500 opacity-100'
            : 'bg-devr-elements-textTertiary opacity-0 group-hover:opacity-60 group-focus-visible:opacity-100 group-focus-visible:bg-accent-500',
        )}
      />
    </div>
  );
}
