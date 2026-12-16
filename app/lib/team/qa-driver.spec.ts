import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QaPageChangedError } from './qa-protocol';

// jsdom comes with Vitest here, without its type package.
type Jsdom = new (html: string, options?: Record<string, unknown>) => { window: Window & typeof globalThis };

const jsdomModule = 'jsdom';
const { JSDOM } = (await import(jsdomModule)) as { JSDOM: Jsdom };

/*
 * The frame driver against a stand-in QA frame: jsdom doesn't load the app,
 * so the test plays the page's agent. It sees what Studio posts to the frame
 * and answers, or announces a new page, the way public/inspector-script.js does.
 */

const APP = 'https://app.test';

type Command = { type: string; id: string; cmd: string; args: Record<string, unknown> };

let dom: { window: Window & typeof globalThis };
let saved: { window: unknown; document: unknown };

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://studio.test/' });
  saved = {
    window: (globalThis as { window?: unknown }).window,
    document: (globalThis as { document?: unknown }).document,
  };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
});

afterEach(() => {
  Object.assign(globalThis, saved);
  dom.window.close();
});

async function setup(options: { loadTimeoutMs?: number } = {}) {
  const { createFrameDriver } = await import('./qa-driver');
  const driver = createFrameDriver(`${APP}/`, { loadTimeoutMs: options.loadTimeoutMs ?? 500 });
  const frame = dom.window.document.querySelector('iframe')!;
  const received: Command[] = [];
  const sources: string[] = [];

  // jsdom gives the frame a new window object on each navigation; capture what Studio sends to the current one.
  const page = () => {
    const current = frame.contentWindow as unknown as { postMessage: unknown; captured?: boolean };

    if (!current.captured) {
      current.captured = true;

      current.postMessage = (message: Command) => {
        received.push(message);
      };
    }

    return current as unknown as Window;
  };

  const fromPage = (data: unknown) =>
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data, origin: APP, source: page() }));

  const ready = (path = '/') => fromPage({ type: 'DEVR_QA_READY', path });

  const reply = (command: Command, data: unknown = {}) =>
    fromPage({ type: 'DEVR_QA_REPLY', id: command.id, ok: true, data });

  const observer = new dom.window.MutationObserver(() => sources.push(frame.getAttribute('src') ?? ''));
  observer.observe(frame, { attributes: true, attributeFilter: ['src'] });

  const next = async (cmd: string) => {
    for (let i = 0; i < 100; i++) {
      page();

      const found = received.find((message) => message.cmd === cmd);

      if (found) {
        received.splice(received.indexOf(found), 1);
        return found;
      }

      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    throw new Error(`Studio never sent ${cmd}`);
  };

  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

  return { driver, frame, ready, reply, next, sources, flush };
}

describe('QA frame driver', () => {
  it('finishes a reload when the reloaded page says it is ready, not on a reply from the old page', async () => {
    const { driver, ready, reply, next, flush } = await setup({ loadTimeoutMs: 2000 });

    const opening = driver.open('/tasks');
    ready('/tasks');
    await opening;

    let done = false;

    const reloading = driver.reload().then(() => (done = true));

    // The old page accepts the reload and goes away; that answer alone doesn't finish it.
    reply(await next('reload'), { path: '/#/tasks' });
    await flush();
    expect(done).toBe(false);

    // The new page announces itself: now the next command can go to it.
    ready('/#/tasks');
    await reloading;
    expect(done).toBe(true);

    const ping = driver.send('ping');
    reply(await next('ping'), { path: '/#/tasks' });
    await expect(ping).resolves.toEqual({ path: '/#/tasks' });
    driver.dispose();
  });

  it('reloads a hash-routed page from outside through a blank page when the page does not answer', async () => {
    const { driver, frame, ready, sources, flush } = await setup({ loadTimeoutMs: 3000 });

    const opening = driver.open('/');
    ready('/#/tasks'); // the app switched to its hash route
    await opening;

    const reloading = driver.reload();

    /*
     * No answer to "reload" (3s) → the driver loads the page itself. Setting the same
     * "#/tasks" address again would only jump within the page, so it clears the frame first.
     */
    await new Promise((resolve) => setTimeout(resolve, 3200));
    frame.dispatchEvent(new dom.window.Event('load'));
    await flush();

    expect(sources.slice(-2)).toEqual(['about:blank', `${APP}/#/tasks`]);

    ready('/#/tasks');
    await expect(reloading).resolves.toBeUndefined();
    driver.dispose();
  }, 10_000);

  it('rejects a command at once when a new page loads before it was answered', async () => {
    const { driver, ready, next } = await setup();

    const opening = driver.open('/');
    ready('/');
    await opening;

    const click = driver.send('click', { name: 'Save' }, 5000);
    await next('click');
    ready('/saved'); // the click posted a form and a new page loaded

    await expect(click).rejects.toBeInstanceOf(QaPageChangedError);
    driver.dispose();
  });
});
