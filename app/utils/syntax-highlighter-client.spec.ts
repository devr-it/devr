import { afterEach, describe, expect, it, vi } from 'vitest';
import { plainCodeHtml, SyntaxHighlighterClient } from './syntax-highlighter-client';

type Listener = (event: any) => void;

/** A worker whose replies the test controls. */
class FakeWorker {
  static instances: FakeWorker[] = [];
  static reply: (request: { id: string; code: string }) => Record<string, unknown> | undefined = (request) => ({
    id: request.id,
    html: `<b>${request.code}</b>`,
  });

  listeners = new Map<string, Listener[]>();
  posted: Array<{ id: string; code: string }> = [];
  terminated = false;

  constructor() {
    FakeWorker.instances.push(this);
  }

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: unknown) {
    this.listeners.get(type)?.forEach((listener) => listener(event));
  }

  postMessage(request: { id: string; code: string }) {
    this.posted.push(request);

    const data = FakeWorker.reply(request);

    if (data) {
      queueMicrotask(() => this.emit('message', { data }));
    }
  }

  terminate() {
    this.terminated = true;
  }
}

afterEach(() => {
  FakeWorker.instances = [];
  FakeWorker.reply = (request) => ({ id: request.id, html: `<b>${request.code}</b>` });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('plainCodeHtml', () => {
  it('escapes markup', () => {
    expect(plainCodeHtml(`<a href="x">'&'</a>`)).toBe(
      '<pre><code>&lt;a href=&quot;x&quot;&gt;&#039;&amp;&#039;&lt;/a&gt;</code></pre>',
    );
  });
});

describe('SyntaxHighlighterClient', () => {
  it('shows plain code when workers are unavailable', async () => {
    vi.stubGlobal('Worker', undefined);
    expect(await new SyntaxHighlighterClient().highlight('<x>', 'html')).toBe(plainCodeHtml('<x>'));
  });

  it('starts one worker lazily, caches results and shares identical requests', async () => {
    vi.stubGlobal('Worker', FakeWorker);

    const client = new SyntaxHighlighterClient();
    expect(FakeWorker.instances).toHaveLength(0);

    const [first, second] = await Promise.all([client.highlight('a', 'ts'), client.highlight('a', 'ts')]);
    expect(first).toBe('<b>a</b>');
    expect(second).toBe('<b>a</b>');
    expect(await client.highlight('a', 'ts')).toBe('<b>a</b>');

    expect(FakeWorker.instances).toHaveLength(1);
    expect(FakeWorker.instances[0].posted).toHaveLength(1);
    expect(client.getCacheStats()).toEqual({ size: 1, maxSize: 500 });

    await client.highlight('a', 'js');
    expect(FakeWorker.instances[0].posted).toHaveLength(2);
  });

  it('falls back without caching when the worker reports an error', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    FakeWorker.reply = (request) => ({ id: request.id, html: 'ignored', error: 'unknown language' });

    const client = new SyntaxHighlighterClient();
    expect(await client.highlight('<x>', 'ts')).toBe(plainCodeHtml('<x>'));
    expect(client.getCacheStats().size).toBe(0);
  });

  it('falls back after five seconds without an answer', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    FakeWorker.reply = () => undefined;

    const pending = new SyntaxHighlighterClient().highlight('slow', 'ts');
    await vi.advanceTimersByTimeAsync(5000);

    expect(await pending).toBe(plainCodeHtml('slow'));
  });

  it('stops using a worker that broke', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    FakeWorker.reply = () => undefined;

    const client = new SyntaxHighlighterClient();
    const pending = client.highlight('x', 'ts');
    const worker = FakeWorker.instances[0];
    worker.emit('error', { message: 'crashed' });

    expect(await pending).toBe(plainCodeHtml('x'));
    expect(worker.terminated).toBe(true);
    expect(await client.highlight('y', 'ts')).toBe(plainCodeHtml('y'));
    expect(FakeWorker.instances).toHaveLength(1);
  });

  it('starts afresh after dispose', async () => {
    vi.stubGlobal('Worker', FakeWorker);

    const client = new SyntaxHighlighterClient();
    await client.highlight('a', 'ts');
    client.dispose();

    expect(FakeWorker.instances[0].terminated).toBe(true);
    expect(client.getCacheStats().size).toBe(0);
    expect(await client.highlight('a', 'ts')).toBe('<b>a</b>');
    expect(FakeWorker.instances).toHaveLength(2);
  });
});
