import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { QA_COMMANDS, withStudioOrigin } from './qa-protocol';

// jsdom comes with Vitest here, without its type package.
type Jsdom = new (html: string, options?: Record<string, unknown>) => { window: Window & typeof globalThis };

const jsdomModule = 'jsdom';
const { JSDOM } = (await import(jsdomModule)) as { JSDOM: Jsdom };

/*
 * The QA agent inside public/inspector-script.js, loaded into a jsdom page.
 * jsdom has no layout, so these cover the protocol: who it answers, which
 * messages it accepts, and that every command answers within its time box.
 */

const STUDIO = 'https://studio.test';
const script = readFileSync(new URL('../../../public/inspector-script.js', import.meta.url), 'utf8');
const agent = script.slice(script.indexOf('Devr QA agent'));

type Reply = { type: string; id?: string; ok?: boolean; data?: Record<string, unknown>; error?: string };

function load(options: { name?: string; origin?: string | null } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><h1>Tasks</h1><button>Add task</button></body></html>', {
    url: `${STUDIO}/app`,
    runScripts: 'outside-only',
  });

  const window = dom.window as unknown as Window & typeof globalThis & { eval(code: string): unknown };
  const posted: { message: Reply; origin: string }[] = [];

  window.name = options.name ?? 'devr-qa';

  // In jsdom the page is its own parent; capture what the agent sends to it.
  (window as unknown as { postMessage: unknown }).postMessage = (message: Reply, origin: string) => {
    posted.push({ message, origin });
  };

  const origin = options.origin === undefined ? STUDIO : options.origin;
  window.eval(origin === null ? script : withStudioOrigin(script, origin));

  const send = (data: unknown, from: { origin?: string; source?: unknown } = {}) => {
    window.dispatchEvent(
      new window.MessageEvent('message', {
        data,
        origin: from.origin ?? STUDIO,
        source: (from.source ?? window) as Window,
      }),
    );
  };

  const reply = async (id: string, ms = 3000) => {
    const until = Date.now() + ms;

    while (Date.now() < until) {
      const found = posted.find((entry) => entry.message.type === 'DEVR_QA_REPLY' && entry.message.id === id);

      if (found) {
        return found;
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    return null;
  };

  return { window, posted, send, reply, close: () => window.close() };
}

describe('QA agent in the preview script', () => {
  it('handles exactly the commands Studio knows', () => {
    const handlers = agent.slice(agent.indexOf('var HANDLERS = {'), agent.indexOf('/* Only well-formed commands'));
    const names = [...handlers.matchAll(/^ {4}(\w+): async/gm)].map((match) => match[1]);

    expect(names.sort()).toEqual([...QA_COMMANDS].sort());
  });

  it('never evaluates code from a message', () => {
    expect(agent).not.toMatch(/\beval\s*\(|new Function|setTimeout\(\s*['"`]|innerHTML\s*=/);
  });

  it('says it is ready, to the Studio origin only, and answers a ping', async () => {
    const page = load();
    const ready = page.posted.find((entry) => entry.message.type === 'DEVR_QA_READY');
    expect(ready).toMatchObject({ message: { path: '/app' }, origin: STUDIO });

    page.send({ type: 'DEVR_QA', id: 'p-1', cmd: 'ping', args: {} });

    const answer = await page.reply('p-1');
    expect(answer).toMatchObject({ origin: STUDIO, message: { ok: true, data: { path: '/app' } } });
    page.close();
  });

  it('stays silent outside the QA frame or without a known Studio origin', () => {
    const qaMessages = (page: ReturnType<typeof load>) =>
      page.posted.filter((entry) => entry.message.type.startsWith('DEVR_QA'));

    const normal = load({ name: '' });
    expect(qaMessages(normal)).toHaveLength(0);
    normal.close();

    const unknown = load({ origin: null });
    expect(qaMessages(unknown)).toHaveLength(0);
    unknown.close();
  });

  it('ignores messages from other origins or windows, unknown commands and bad arguments', async () => {
    const page = load();
    const other = new JSDOM('').window;

    page.send({ type: 'DEVR_QA', id: 'o-1', cmd: 'ping' }, { origin: 'https://evil.test' });
    page.send({ type: 'DEVR_QA', id: 'o-2', cmd: 'ping' }, { source: other });
    page.send({ type: 'DEVR_QA', id: 'o-3', cmd: 'eval', args: { code: 'alert(1)' } });
    page.send({ type: 'DEVR_QA', id: 'o-4', cmd: 'click', args: { name: { toString: 'x' } } });
    page.send({ type: 'DEVR_QA', id: 'o-5', cmd: 'click', args: { name: 'x'.repeat(501) } });
    page.send({ type: 'DEVR_QA', id: 'bad id!', cmd: 'ping' });
    page.send({ type: 'DEVR_QA', id: 'o-6', cmd: 'constructor' });
    page.send({ type: 'DEVR_QA', id: 'o-7', cmd: 'ping', args: [1] });

    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(page.posted.filter((entry) => entry.message.type === 'DEVR_QA_REPLY')).toHaveLength(0);
    other.close();
    page.close();
  });

  it('reads text on the page and gives up waiting within its time box', async () => {
    const page = load();

    page.send({ type: 'DEVR_QA', id: 'f-1', cmd: 'findText', args: { text: 'tasks' } });
    expect((await page.reply('f-1'))?.message).toMatchObject({ ok: true, data: { found: true } });

    const started = Date.now();
    page.send({ type: 'DEVR_QA', id: 'f-2', cmd: 'findText', args: { text: 'Not there', timeoutMs: 300 } });
    expect((await page.reply('f-2'))?.message).toMatchObject({ ok: true, data: { found: false } });
    expect(Date.now() - started).toBeLessThan(2000);
    page.close();
  });

  it('reports a missing target as NOT_FOUND and refuses requests off the site', async () => {
    const page = load();

    page.send({ type: 'DEVR_QA', id: 'c-1', cmd: 'fill', args: { label: 'Nope', value: 'x' } });
    expect((await page.reply('c-1'))?.message).toMatchObject({ ok: false, error: expect.stringMatching(/^NOT_FOUND/) });

    page.send({ type: 'DEVR_QA', id: 'r-1', cmd: 'request', args: { path: '//evil.test/x' } });
    expect((await page.reply('r-1'))?.message).toMatchObject({ ok: false });

    page.send({ type: 'DEVR_QA', id: 'n-1', cmd: 'navigate', args: { path: 'https://evil.test' } });
    expect((await page.reply('n-1'))?.message).toMatchObject({ ok: false });
    page.close();
  });

  it('collects errors and accepts dialogs so nothing blocks', async () => {
    const page = load();

    (page.window as unknown as { console: Console }).console.error('Boom: list failed');
    expect(page.window.confirm('Delete?')).toBe(true);

    page.send({ type: 'DEVR_QA', id: 'd-1', cmd: 'diagnostics', args: { reset: true } });

    const log = (await page.reply('d-1'))?.message.data as { console: string[]; dialogs: string[] };
    expect(log.console).toContain('Boom: list failed');
    expect(log.dialogs).toContain('confirm: Delete?');

    page.send({ type: 'DEVR_QA', id: 'd-2', cmd: 'diagnostics', args: {} });
    expect(((await page.reply('d-2'))?.message.data as { console: string[] }).console).toEqual([]);
    page.close();
  });
  it('puts the browser storage it shares with the preview back exactly, without counting its copy as an app save', async () => {
    const page = load();
    const store = page.window.localStorage;
    store.setItem('studio.session:dev', 'person-token');
    store.setItem('theme', 'dark');

    page.send({ type: 'DEVR_QA', id: 's-1', cmd: 'storage', args: { op: 'save' } });
    expect((await page.reply('s-1'))?.message).toMatchObject({ ok: true, data: { saved: 2 } });

    // What the checks do: sign up as the test account, change a setting, add a key.
    page.send({ type: 'DEVR_QA', id: 'd-0', cmd: 'diagnostics', args: { reset: true } });
    expect(((await page.reply('d-0'))?.message.data as { storage: string[] }).storage).not.toContain(
      'devr.qa.saved-storage',
    );
    store.setItem('studio.session:dev', 'qa-token');
    store.removeItem('theme');
    store.setItem('draft', 'Devr test 13713');

    page.send({ type: 'DEVR_QA', id: 's-2', cmd: 'storage', args: { op: 'restore' } });
    expect((await page.reply('s-2'))?.message).toMatchObject({ ok: true, data: { restored: 2 } });

    const all = Object.fromEntries(
      Array.from({ length: store.length }, (_, i) => [store.key(i), store.getItem(store.key(i)!)]),
    );
    expect(all).toEqual({ 'studio.session:dev': 'person-token', theme: 'dark' });

    page.send({ type: 'DEVR_QA', id: 's-3', cmd: 'storage', args: { op: 'restore' } });
    expect((await page.reply('s-3'))?.message).toMatchObject({ ok: false, error: expect.stringMatching(/^NOT_FOUND/) });
    page.close();
  });

  it('answers a reload before the page goes away', async () => {
    const page = load();

    page.send({ type: 'DEVR_QA', id: 'l-1', cmd: 'reload', args: {} });
    expect((await page.reply('l-1'))?.message).toMatchObject({ ok: true, data: { path: '/app' } });
    page.close();
  });
});
