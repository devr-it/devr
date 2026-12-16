import { memo, useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { toast as notify } from 'react-toastify';
import { areaBetween, attachToChat, frameSourceArea, isUsableArea, type Area, type Point } from './screenshot-area';

type SelectorProps = {
  readonly isSelectionMode: boolean;
  readonly setIsSelectionMode: (on: boolean) => void;
  readonly containerRef: RefObject<HTMLElement | null>;
};

/** Time for a freshly shared screen to paint its first frame into the video. */
const FIRST_FRAME_DELAY_MS = 300;

const NOTICE = {
  noStream: 'Failed to initialize screen capture',
  added: 'Screenshot captured and added to chat',
  notAdded: 'Could not add screenshot to chat',
  failed: 'Failed to capture screenshot',
} as const;

/** The two corners of an in-progress drag; `null` while nothing is dragged. */
type Drag = { from: Point; to: Point } | null;

const OVERLAY_STYLE = { zIndex: 50, pointerEvents: 'all', transition: 'opacity 0.1s ease-in-out' } as const;

/*
 * Drag over the preview to pick an area; on release the area is captured
 * through screen sharing and attached to the chat input as a PNG. The shared
 * screen stays open between captures and closes when the user stops sharing
 * or the preview goes away.
 */
export const ScreenshotSelector = memo((props: SelectorProps) => {
  const { isSelectionMode: active, setIsSelectionMode: setActive, containerRef } = props;
  const [drag, setDrag] = useState<Drag>(null);
  const [busy, setBusy] = useState(false);

  const leaveSelection = useCallback(() => {
    setDrag(null);
    setBusy(false);
    setActive(false);
  }, [setActive]);

  const screen = useScreenCapture(leaveSelection);
  const area = drag ? areaBetween(drag.from, drag.to) : null;

  const shoot = useCallback(async () => {
    const host = containerRef.current;

    if (area === null || host === null) {
      return;
    }

    if (!isUsableArea(area)) {
      setDrag(null); // a click, not a selection
      return;
    }

    setBusy(true);

    try {
      const frameSource = await screen.open();

      if (frameSource === null) {
        notify.error(NOTICE.noStream);
        return;
      }

      await delay(FIRST_FRAME_DELAY_MS);

      const png = await cropFrame(frameSource, area, host);
      const attached = attachToChat(new File([png], 'screenshot.png', { type: 'image/png' }), await asDataUrl(png));

      if (attached) {
        notify.success(NOTICE.added);
      } else {
        notify.error(NOTICE.notAdded);
      }
    } catch (failure) {
      console.error('Screenshot capture failed:', failure);
      notify.error(NOTICE.failed);
      screen.close();
    } finally {
      leaveSelection();
    }
  }, [area, screen, containerRef, leaveSelection]);

  if (!active) {
    return null;
  }

  const localPoint = (e: MouseEvent<HTMLDivElement>): Point => {
    const { left, top } = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - left, y: e.clientY - top };
  };

  const swallow = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      data-testid="screenshot-selector"
      className="absolute inset-0 cursor-crosshair select-none"
      style={{
        ...OVERLAY_STYLE,
        opacity: busy ? 0 : 1,
        backgroundColor: busy ? 'transparent' : 'rgba(0, 0, 0, 0.1)',
      }}
      onMouseDown={(e) => {
        swallow(e);

        const at = localPoint(e);
        setDrag({ from: at, to: at });
      }}
      onMouseMove={(e) => {
        swallow(e);

        const to = localPoint(e);
        setDrag((current) => current && { ...current, to });
      }}
      onMouseUp={shoot}
      onMouseLeave={() => {
        if (!busy) {
          setDrag(null);
        }
      }}
    >
      {area && !busy ? (
        <div
          data-testid="screenshot-area"
          className="absolute border-2 border-blue-500 bg-blue-200 bg-opacity-20"
          style={{ left: area.left, top: area.top, width: area.width, height: area.height }}
        />
      ) : null}
    </div>
  );
});

function delay(ms: number) {
  return new Promise<void>((done) => setTimeout(done, ms));
}

/** Options for `getDisplayMedia`; several are newer than the DOM typings. */
const SHARE_REQUEST = {
  audio: false,
  video: { displaySurface: 'window' },
  preferCurrentTab: true,
  surfaceSwitching: 'include',
  systemAudio: 'exclude',
} as unknown as DisplayMediaStreamOptions;

/**
 * A shared screen played into a hidden video element. `open` asks for the
 * screen the first time and reuses it afterwards; `onEnded` runs when the
 * user stops sharing from the browser.
 */
function useScreenCapture(onEnded: () => void) {
  const live = useRef<{ stream: MediaStream; video: HTMLVideoElement } | null>(null);
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;

  const close = useCallback(() => {
    const held = live.current;
    live.current = null;

    if (!held) {
      return;
    }

    held.video.pause();
    held.video.srcObject = null;
    held.video.remove();

    for (const t of held.stream.getTracks()) {
      t.stop();
    }
  }, []);

  const open = useCallback(async (): Promise<HTMLVideoElement | null> => {
    if (live.current) {
      return live.current.video;
    }

    try {
      const shared = await navigator.mediaDevices.getDisplayMedia(SHARE_REQUEST);
      const sink = Object.assign(document.createElement('video'), { muted: true });
      Object.assign(sink.style, { position: 'fixed', opacity: '0', pointerEvents: 'none', zIndex: '-1' });
      document.body.appendChild(sink);

      live.current = { stream: shared, video: sink };
      shared.addEventListener('inactive', () => {
        close();
        endedRef.current();
      });

      sink.srcObject = shared;
      await sink.play();

      return sink;
    } catch (reason) {
      console.error('Screen sharing was not started:', reason);
      close();

      return null;
    }
  }, [close]);

  useEffect(() => close, [close]);

  return { open, close };
}

/** The selected part of the current video frame as a PNG, at the selection's on-screen size. */
async function cropFrame(video: HTMLVideoElement, area: Area, host: HTMLElement): Promise<Blob> {
  const hostBox = host.getBoundingClientRect();

  const from = frameSourceArea(area, {
    container: { left: hostBox.left, top: hostBox.top },
    scroll: { x: window.scrollX, y: window.scrollY },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    frame: { width: video.videoWidth, height: video.videoHeight },
  });

  const out = Object.assign(document.createElement('canvas'), {
    width: Math.round(area.width),
    height: Math.round(area.height),
  });

  const pen = out.getContext('2d');

  if (pen === null) {
    throw new Error('Canvas 2D context unavailable');
  }

  pen.drawImage(video, from.left, from.top, from.width, from.height, 0, 0, out.width, out.height);

  return new Promise<Blob>((ok, fail) =>
    out.toBlob((png) => (png ? ok(png) : fail(new Error('The screenshot could not be encoded'))), 'image/png'),
  );
}

function asDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((ok, fail) => {
    const fileReader = new FileReader();
    fileReader.addEventListener('load', () => ok(String(fileReader.result)));
    fileReader.addEventListener('error', () => fail(fileReader.error ?? new Error('The screenshot could not be read')));
    fileReader.readAsDataURL(blob);
  });
}
