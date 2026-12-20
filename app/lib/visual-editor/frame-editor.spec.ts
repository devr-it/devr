import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OLD_NAME } from '~/lib/common/old-name';

// jsdom comes with Vitest here, without its type package.
type Jsdom = new (html: string, options?: Record<string, unknown>) => { window: Window & typeof globalThis };

const jsdomModule = 'jsdom';
const { JSDOM } = (await import(jsdomModule)) as { JSDOM: Jsdom };

/*
 * The visual editor inside public/inspector-script.js, loaded into a jsdom
 * page: selection reports where the element is in the code, text is edited
 * in place and handed to the workbench, keys reach undo and redo.
 */

const script = readFileSync(new URL('../../../public/inspector-script.js', import.meta.url), 'utf8');
const editor = script.slice(0, script.indexOf('/*\n * Devr app tester.'));

type Message = { type: string; [key: string]: unknown };

const PAGE = `<!doctype html><html><body>
  <main data-devr-loc="src/App.tsx:6:5" class="p-6">
    <h1 data-devr-loc="src/App.tsx:7:7" class="text-2xl">Hello</h1>
    <button data-devr-loc="src/Button.tsx:3:10" data-devr-use="src/App.tsx:8:7" class="px-4"><span>Save</span></button>
    <li data-devr-loc="src/App.tsx:10:9">a</li>
    <li data-devr-loc="src/App.tsx:10:9">b</li>
  </main>
</body></html>`;

function load(html = PAGE) {
  const dom = new JSDOM(html, { url: 'https://preview.test/', runScripts: 'outside-only' });
  const window = dom.window as unknown as Window & typeof globalThis & { eval(code: string): unknown };
  const posted: Message[] = [];

  (window as unknown as { postMessage: unknown }).postMessage = (message: Message) => posted.push(message);
  window.eval(editor);

  const send = (data: Message) =>
    window.dispatchEvent(new window.MessageEvent('message', { data, source: window as Window }));

  const last = (type: string) => [...posted].reverse().find((message) => message.type === type);
  const $ = (selector: string) => window.document.querySelector(selector) as HTMLElement;

  const click = (element: Element, type = 'click') =>
    element.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true }));

  return { window, posted, send, last, $, click };
}

describe('visual editor in the preview', () => {
  it('announces itself and does nothing until edit mode is on', () => {
    const page = load();
    expect(page.posted[0]).toEqual({ type: 'INSPECTOR_READY' });

    const event = new page.window.MouseEvent('click', { bubbles: true, cancelable: true });
    page.$('h1').dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(page.last('INSPECTOR_CLICK')).toBeUndefined();
  });

  it('selects on click and reports where the element is written', () => {
    const page = load();
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });
    page.click(page.$('h1'));

    expect(page.last('INSPECTOR_CLICK')?.elementInfo).toMatchObject({
      tagName: 'H1',
      classAttr: 'text-2xl',
      loc: 'src/App.tsx:7:7',
      use: null,
      textOnly: true,
      textContent: 'Hello',
      count: 1,
    });
    expect(page.window.document.querySelector('[data-devr-overlay]')).not.toBeNull();
  });

  it('selects the nearest element with a code location, and counts repeats', () => {
    const page = load();
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });

    page.click(page.$('button span'));
    expect(page.last('INSPECTOR_CLICK')?.elementInfo).toMatchObject({
      tagName: 'BUTTON',
      loc: 'src/Button.tsx:3:10',
      use: 'src/App.tsx:8:7',
      textOnly: false,
    });

    page.click(page.window.document.querySelectorAll('li')[1]);
    expect(page.last('INSPECTOR_CLICK')?.elementInfo).toMatchObject({ count: 2, index: 1 });
  });

  it('keeps links and buttons still while editing', () => {
    const page = load();
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });

    let clicked = false;
    page.$('button').addEventListener('click', () => (clicked = true));
    page.click(page.$('button'));
    expect(clicked).toBe(false);
  });

  it('edits text in place and hands the change to the workbench', () => {
    const page = load();
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });

    const h1 = page.$('h1');
    const textNode = h1.firstChild as Text;
    page.click(h1, 'dblclick');
    expect(h1.getAttribute('contenteditable')).toBeTruthy();

    h1.textContent = 'Welcome';
    h1.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    expect(page.last('DEVR_EDIT_TEXT_COMMIT')).toEqual({
      type: 'DEVR_EDIT_TEXT_COMMIT',
      previous: 'Hello',
      next: 'Welcome',
    });
    expect(h1.hasAttribute('contenteditable')).toBe(false);

    // React's own text node is back in place, showing the new text.
    expect(h1.firstChild).toBe(textNode);
    expect(textNode.data).toBe('Welcome');

    // The code could not take it: the page shows the old text again.
    page.send({ type: 'DEVR_EDIT_TEXT_RESULT', ok: false });
    expect(textNode.data).toBe('Hello');
  });

  it('cancels text editing with Escape', () => {
    const page = load();
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });

    const h1 = page.$('h1');
    page.click(h1);
    page.send({ type: 'DEVR_EDIT_START_TEXT' });
    h1.textContent = 'Nope';
    h1.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

    expect(h1.textContent).toBe('Hello');
    expect(page.last('DEVR_EDIT_TEXT_COMMIT')).toBeUndefined();
  });

  it('sends undo, redo and deselect keys to the workbench', () => {
    const page = load();
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });
    page.click(page.$('h1'));

    const key = (init: KeyboardEventInit) =>
      page.window.document.dispatchEvent(
        new page.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      );

    key({ key: 'z', metaKey: true });
    expect(page.last('DEVR_EDIT_KEY')).toEqual({ type: 'DEVR_EDIT_KEY', action: 'undo' });
    key({ key: 'z', metaKey: true, shiftKey: true });
    expect(page.last('DEVR_EDIT_KEY')).toEqual({ type: 'DEVR_EDIT_KEY', action: 'redo' });
    key({ key: 'Escape' });
    expect(page.last('DEVR_EDIT_KEY')).toEqual({ type: 'DEVR_EDIT_KEY', action: 'deselect' });
  });

  it('selects the container and finds the element again after a reload', () => {
    const page = load();
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });
    page.click(page.$('h1'));
    page.send({ type: 'DEVR_EDIT_PARENT' });
    expect(page.last('INSPECTOR_CLICK')?.elementInfo).toMatchObject({ tagName: 'MAIN' });

    page.send({ type: 'DEVR_EDIT_RESELECT', loc: 'src/App.tsx:10:9', index: 1 });
    expect(page.last('DEVR_EDIT_UPDATE')?.elementInfo).toMatchObject({ tagName: 'LI', textContent: 'b' });

    page.send({ type: 'DEVR_EDIT_RESELECT', loc: 'src/Gone.tsx:1:1' });
    expect(page.last('DEVR_EDIT_LOST')).toBeDefined();
  });

  it('reads the stamps of projects made under the previous name', () => {
    const page = load(PAGE.replaceAll('data-devr-', `data-${OLD_NAME}-`));
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });
    page.click(page.$('button span'));

    expect(page.last('INSPECTOR_CLICK')?.elementInfo).toMatchObject({
      loc: 'src/Button.tsx:3:10',
      use: 'src/App.tsx:8:7',
    });
  });

  it('reports changed classes after the dev server reloads them', async () => {
    const page = load();
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });
    page.click(page.$('h1'));
    page.$('h1').setAttribute('class', 'text-4xl');

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(page.last('DEVR_EDIT_UPDATE')?.elementInfo).toMatchObject({ classAttr: 'text-4xl' });
  });

  it('removes everything it drew when edit mode ends', () => {
    const page = load();
    page.send({ type: 'INSPECTOR_ACTIVATE', active: true });
    page.click(page.$('h1'));
    page.send({ type: 'INSPECTOR_ACTIVATE', active: false });

    expect(page.window.document.querySelector('[data-devr-overlay]')).toBeNull();

    const event = new page.window.MouseEvent('click', { bubbles: true, cancelable: true });
    page.$('button').dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
