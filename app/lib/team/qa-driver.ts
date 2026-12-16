import {
  QA_FRAME_NAME,
  QA_READY,
  QaChannel,
  QaTimeoutError,
  type QaArgs,
  type QaCommand,
  DEFAULT_COMMAND_TIMEOUT_MS,
} from '~/lib/team/qa-protocol';
import type { QaDriver } from '~/lib/team/qa-runner';

/*
 * The browser driver: an invisible frame showing the app, separate from the
 * preview the person is looking at, so checks never move their screen. It
 * talks to the QA agent in public/inspector-script.js over postMessage and
 * accepts messages only from that frame's window at the app's origin.
 */

export const LOAD_TIMEOUT_MS = 20_000;

/** How long the page has to accept a reload before Studio reloads the frame itself. */
export const RELOAD_ASK_MS = 3_000;

export interface FrameDriver extends QaDriver {
  dispose(): void;
}

export function createFrameDriver(baseUrl: string, options: { loadTimeoutMs?: number } = {}): FrameDriver {
  const origin = new URL(baseUrl).origin;
  const frame = document.createElement('iframe');
  const loadTimeout = options.loadTimeoutMs ?? LOAD_TIMEOUT_MS;

  let readyWaiters: (() => void)[] = [];
  let currentPath = '/';

  frame.name = QA_FRAME_NAME;
  frame.title = 'Devr app check';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin');
  frame.setAttribute('allow', 'cross-origin-isolated');

  /*
   * Inside the window (off-screen frames get throttled) but invisible and
   * out of the way. The width is the viewport the app sees.
   */
  Object.assign(frame.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '1280px',
    height: '800px',
    border: '0',
    opacity: '0',
    pointerEvents: 'none',
    zIndex: '-1',
  });

  const channel = new QaChannel((message) => frame.contentWindow?.postMessage(message, origin));

  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || event.origin !== origin) {
      return;
    }

    if (event.data && typeof event.data === 'object' && event.data.type === QA_READY) {
      // A new page: the old one's agent is gone, so nothing it was asked can still be answered.
      channel.pageChanged();

      const path = (event.data as { path?: unknown }).path;

      if (typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')) {
        currentPath = path;
      }

      const waiters = readyWaiters;
      readyWaiters = [];
      waiters.forEach((resolve) => resolve());

      return;
    }

    channel.receive(event.data);
  };

  window.addEventListener('message', onMessage);
  document.body.appendChild(frame);

  const nextReady = () =>
    new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined = undefined;

      const done = () => {
        clearTimeout(timer);
        resolve();
      };

      timer = setTimeout(() => {
        readyWaiters = readyWaiters.filter((waiter) => waiter !== done);
        reject(new QaTimeoutError('the page to load', loadTimeout));
      }, loadTimeout);
      readyWaiters.push(done);
    });

  /*
   * A URL with a #fragment that matches the page already showing is only a
   * jump within that page (hash-routed apps: "/#/tasks"), so the page would
   * never load again and never say it is ready. Clearing the frame first
   * makes it a real page load.
   */
  const clearFrame = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, 2000);

      function done() {
        clearTimeout(timer);
        frame.removeEventListener('load', done);
        resolve();
      }

      frame.addEventListener('load', done);
      frame.src = 'about:blank';
    });

  const open = async (path: string) => {
    const url = new URL(path, baseUrl);

    if (url.origin !== origin) {
      throw new Error('Checks stay on the app');
    }

    if (url.hash && frame.getAttribute('src')) {
      await clearFrame();
    }

    const ready = nextReady();
    currentPath = url.pathname + url.search + url.hash;

    // Assigning the same URL again still reloads the frame.
    frame.src = url.href;
    await ready;
  };

  return {
    send: (cmd: QaCommand, args?: QaArgs, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS) => channel.send(cmd, args, timeoutMs),
    open,
    async reload() {
      /*
       * The page reloads itself (location.reload keeps its exact address,
       * hash routes included) after answering; the reload is done when the
       * new page's agent says it is ready. The old page can't answer anything
       * after that, so nothing else is waited for.
       */
      const ready = nextReady();

      // Handled below; this keeps a timeout that fires while asking from going unnoticed.
      ready.catch(() => undefined);

      try {
        await channel.send('reload', {}, RELOAD_ASK_MS);
      } catch {
        // No agent answering (the page is stuck or gone): load the last known address from outside.
        await open(currentPath);

        return;
      }

      await ready;
    },
    async setViewport(width: number) {
      if (frame.style.width !== `${width}px`) {
        frame.style.width = `${width}px`;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    },
    async setScheme(scheme: 'light' | 'dark') {
      // The frame's color-scheme becomes the page's prefers-color-scheme.
      frame.style.colorScheme = scheme === 'dark' ? 'dark' : 'light';
    },
    dispose() {
      channel.close();
      window.removeEventListener('message', onMessage);
      readyWaiters = [];
      frame.remove();
    },
  };
}
