/*
 * Code-block highlighting runs in a Web Worker (workers/syntax-highlighter.worker.ts)
 * so streaming a long answer never blocks the page.
 *
 * Finished HTML is remembered per language + theme + code. Anything that goes
 * wrong (no worker support, a crashed worker, a slow reply) degrades to escaped
 * plain text: `highlight()` always resolves.
 */
import type * as shiki from 'shiki';
import { createScopedLogger } from './logger';
import { LruCache } from './lru-cache';

const log = createScopedLogger('SyntaxHighlighter');

/** How many highlighted blocks are kept, and how long one may take. */
const REMEMBERED_BLOCKS = 500;
const GIVE_UP_AFTER_MS = 5000;

const FALLBACK_THEME: shiki.BundledTheme = 'dark-plus';

const ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#039;'],
]);

/** The code as escaped, unhighlighted HTML. */
export function plainCodeHtml(code: string): string {
  const safe = code.replace(/[&<>"']/g, (ch) => ESCAPES.get(ch)!);
  return `<pre><code>${safe}</code></pre>`;
}

type Reply = { id: string; html: string; error?: string };

/** A request posted to the worker that has not been answered yet. */
type Outstanding = { finish: (html?: string) => void; deadline: ReturnType<typeof setTimeout> };

export class SyntaxHighlighterClient {
  /** `undefined` = not started yet; `null` = unusable, stay on plain text. */
  #worker: Worker | null | undefined;
  #outstanding = new Map<string, Outstanding>();
  #shared = new Map<string, Promise<string>>();
  #done = new LruCache<string, string>(REMEMBERED_BLOCKS);
  #counter = 0;

  #ensureWorker(): Worker | null {
    if (this.#worker === undefined) {
      this.#worker = this.#launch();
    }

    return this.#worker;
  }

  #launch(): Worker | null {
    let worker: Worker;

    try {
      worker = new Worker(new URL('../workers/syntax-highlighter.worker.ts', import.meta.url), { type: 'module' });
    } catch (reason) {
      log.warn('Highlighting worker unavailable; showing plain code', reason);
      return null;
    }

    worker.addEventListener('message', ({ data }: MessageEvent<Reply>) => {
      this.#answer(data.id, data.error ? undefined : data.html);
    });
    worker.addEventListener('error', (failure) => {
      log.error('Highlighting worker failed; showing plain code from now on', failure.message);
      this.#shutDown();
    });

    return worker;
  }

  #answer(id: string, html?: string) {
    const entry = this.#outstanding.get(id);

    if (!entry) {
      return;
    }

    this.#outstanding.delete(id);
    clearTimeout(entry.deadline);
    entry.finish(html);
  }

  /** Kills the worker and settles every open request as a fallback. */
  #shutDown() {
    this.#worker?.terminate();
    this.#worker = null;
    Array.from(this.#outstanding.keys()).forEach((id) => this.#answer(id));
  }

  #request(worker: Worker, code: string, language: shiki.BundledLanguage, theme: shiki.BundledTheme) {
    this.#counter += 1;

    const id = `highlight-${this.#counter}`;

    return new Promise<string | undefined>((finish) => {
      const deadline = setTimeout(() => {
        log.warn(`Highlighting ${language} took over ${GIVE_UP_AFTER_MS}ms; showing plain code`);
        this.#answer(id);
      }, GIVE_UP_AFTER_MS);

      this.#outstanding.set(id, { finish, deadline });
      worker.postMessage({ id, code, language, theme });
    });
  }

  /** Highlighted HTML for `code`; identical concurrent calls share one worker request. */
  async highlight(
    code: string,
    language: shiki.BundledLanguage,
    theme: shiki.BundledTheme = FALLBACK_THEME,
  ): Promise<string> {
    const key = [language, theme, code].join('\u0000');
    const remembered = this.#done.get(key);

    if (remembered !== undefined) {
      return remembered;
    }

    const worker = this.#ensureWorker();

    if (worker === null) {
      return plainCodeHtml(code);
    }

    const existing = this.#shared.get(key);

    if (existing) {
      return existing;
    }

    const result = this.#request(worker, code, language, theme).then((html) => {
      this.#shared.delete(key);

      if (html !== undefined) {
        this.#done.set(key, html);
      }

      return html ?? plainCodeHtml(code);
    });

    this.#shared.set(key, result);

    return result;
  }

  /** Cache fill level, for tests and diagnostics. */
  getCacheStats() {
    return { size: this.#done.size, maxSize: this.#done.capacity };
  }

  /** Stops the worker and forgets everything; the next highlight() starts a fresh worker. */
  dispose(): void {
    this.#shutDown();
    this.#worker = undefined;
    this.#shared.clear();
    this.#done.clear();
  }
}

let sharedClient: SyntaxHighlighterClient | undefined;

/** Highlights with the page-wide client, creating it on first use. */
export function highlightCode(code: string, language: shiki.BundledLanguage, theme = FALLBACK_THEME) {
  sharedClient ??= new SyntaxHighlighterClient();
  return sharedClient.highlight(code, language, theme);
}
