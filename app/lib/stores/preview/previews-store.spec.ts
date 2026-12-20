import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewsStore, usePreviewStore } from './previews';
import type { ProjectRuntime } from '~/lib/devr-runtime/types';

type Listener = (...args: any[]) => void;

/** A runtime that reports ports when the test says so. */
function fakeRuntime() {
  const listeners = new Map<string, Listener[]>();

  const runtime = {
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return () => undefined;
    },
  };

  return {
    runtime: Promise.resolve(runtime as unknown as ProjectRuntime),
    emit: (event: string, ...args: unknown[]) => listeners.get(event)?.forEach((listener) => listener(...args)),
  };
}

/** Every BroadcastChannel opened during a test, with what was posted to it. */
const channels: FakeChannel[] = [];

class FakeChannel {
  posted: unknown[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(readonly name: string) {
    channels.push(this);
  }

  postMessage(data: unknown) {
    this.posted.push(data);
  }

  close() {
    /* nothing to release */
  }
}

const SANDBOX = 'https://p5173-q7x2.preview.devr.it';
const IN_BROWSER = 'https://abc123.local-credentialless.webcontainer-api.io';

beforeEach(() => {
  channels.length = 0;
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function storeWithPorts() {
  const { runtime, emit } = fakeRuntime();
  const store = new PreviewsStore(runtime);
  await runtime;
  await Promise.resolve();

  return { store, emit, channel: channels.at(-1)! };
}

describe('PreviewsStore', () => {
  it('follows ports opening and closing', async () => {
    const { store, emit } = await storeWithPorts();

    emit('port', 5173, 'open', SANDBOX);
    emit('port', 3000, 'open', IN_BROWSER);
    expect(store.previews.get().map((preview) => preview.port)).toEqual([5173, 3000]);

    emit('port', 5173, 'close', SANDBOX);
    expect(store.previews.get()).toEqual([{ port: 3000, ready: true, baseUrl: IN_BROWSER }]);
  });

  it('asks other tabs to reload sandbox previews as well as in-browser ones', async () => {
    const { store, emit, channel } = await storeWithPorts();

    emit('port', 5173, 'open', SANDBOX);
    emit('port', 3000, 'open', IN_BROWSER);
    channel.posted.length = 0;

    store.refreshAllPreviews();

    expect(channel.posted).toEqual([
      expect.objectContaining({ type: 'file-change', previewId: 'p5173-q7x2.preview.devr.it' }),
      expect.objectContaining({ type: 'file-change', previewId: 'abc123' }),
    ]);
  });

  it('reloads a preview once when another tab reports changes, ignoring stale reports', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 0));

    const { store, emit, channel } = await storeWithPorts();
    emit('port', 5173, 'open', SANDBOX);

    const seen: boolean[] = [];
    store.previews.listen((previews) => seen.push(previews[0].ready));

    const previewId = 'p5173-q7x2.preview.devr.it';
    const now = Date.now() + 1000;
    channel.onmessage?.({ data: { type: 'file-change', previewId, timestamp: now } } as MessageEvent);
    channel.onmessage?.({ data: { type: 'file-change', previewId, timestamp: now + 1 } } as MessageEvent);
    channel.onmessage?.({ data: { type: 'file-change', previewId, timestamp: now - 5 } } as MessageEvent);
    channel.onmessage?.({ data: { type: 'state-change', previewId, timestamp: now + 9 } } as MessageEvent);
    channel.onmessage?.({ data: 'garbage' } as MessageEvent);

    await vi.advanceTimersByTimeAsync(400);

    expect(seen).toEqual([false, true]);
  });

  it('forgets previews and pending reloads on reset', async () => {
    const { store, emit } = await storeWithPorts();
    emit('port', 5173, 'open', SANDBOX);
    store.refreshPreview('p5173-q7x2.preview.devr.it');
    store.reset();
    await vi.advanceTimersByTimeAsync(400);

    expect(store.previews.get()).toEqual([]);
  });

  it('works without BroadcastChannel and survives a runtime that fails to start', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);

    const store = new PreviewsStore(Promise.reject(new Error('no runtime')));
    await Promise.resolve();

    expect(() => store.refreshAllPreviews()).not.toThrow();
    expect(store.previews.get()).toEqual([]);
  });

  it('hands components the store connected to the runtime', async () => {
    const { store } = await storeWithPorts();
    expect(usePreviewStore()).toBe(store);
  });
});

it('ignores a queued animation frame after the project resets', async () => {
  let frame!: () => void;
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    frame = callback;
  });

  const { store, emit } = await storeWithPorts();
  emit('port', 5173, 'open', SANDBOX);
  store.refreshPreview('p5173-q7x2.preview.devr.it');
  await vi.advanceTimersByTimeAsync(301);
  store.reset();

  const after = store.previews.get();
  frame();
  expect(store.previews.get()).toBe(after);
});
