/*
 * usePromptEnhancer against a scripted /api/enhancer: the request it builds,
 * how streamed text reaches the prompt box, how failures restore the draft,
 * and how newer calls, resets and unmounting cancel the older ones.
 */
import * as RTL from '@testing-library/react';
import * as fc from 'fast-check';
import * as toastify from 'react-toastify';
import { vi, it, expect, describe, afterEach, beforeEach } from 'vitest';
import * as stream from './prompt-enhancer-stream';
import { usePromptEnhancer as useEnhancer } from './usePromptEnhancer';
import * as schemas from '~/lib/.server/api/schemas';
import * as history from '~/lib/stores/conversation/active-chat';
import type * as Model from '~/types/model';

vi.mock('react-toastify', () => {
  const toast = { info: vi.fn(), error: vi.fn(), success: vi.fn() };
  return { toast };
});

const errorToast = vi.mocked(toastify.toast.error);
const PROVIDER = { name: 'Contoso', staticModels: [] } as Model.ProviderInfo;
const utf8 = new TextEncoder();
const ENHANCER_ROUTE = '/api/enhancer';

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
type Rendered = RTL.RenderHookResult<ReturnType<typeof useEnhancer>, unknown>;

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;

  const promise = new Promise<T>((r) => {
    resolve = r;
  });

  return { promise, resolve };
}

function installFetch(impl: Fetcher) {
  const fetchMock = vi.fn<Fetcher>(impl);
  vi.stubGlobal('fetch', fetchMock); // restored in afterEach

  return fetchMock;
}

/** Splits the UTF-8 bytes of `text` into pieces of `size` bytes (characters may be cut). */
function chop(text: string, size: number) {
  const bytes = utf8.encode(text);
  const pieces: Uint8Array[] = [];

  for (let start = 0; start < bytes.length; start += size) {
    pieces.push(bytes.subarray(start, start + size));
  }

  return pieces;
}

function okStream(pieces: Uint8Array[]) {
  const pending = pieces.slice();

  const body = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      const piece = pending.shift();

      if (piece) {
        ctrl.enqueue(piece);
      } else {
        ctrl.close();
      }
    },
  });

  return new Response(body);
}

/** Sends `first`, then stays open until `breakWith` is called. */
function openEnded(first: string) {
  let ctrl: ReadableStreamDefaultController<Uint8Array> | undefined;

  const body = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
      c.enqueue(utf8.encode(first));
    },
  });

  return { response: new Response(body), breakWith: (reason: unknown) => ctrl?.error(reason) };
}

const jsonError = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status });

function render(): Rendered {
  return RTL.renderHook(() => useEnhancer());
}

function state(hook: Rendered) {
  const { enhancingPrompt, promptEnhanced } = hook.result.current;
  return { enhancingPrompt, promptEnhanced };
}

/** Runs one enhancement to completion and returns every value written to the box. */
async function enhance(hook: Rendered, draft: string, keys?: Record<string, string>) {
  const written: string[] = [];

  const write = (value: string) => {
    written.push(value);
  };

  await RTL.act(() => hook.result.current.enhancePrompt(draft, write, 'model-x', PROVIDER, keys));

  return written;
}

const aborted = (mock: ReturnType<typeof installFetch>, n: number) =>
  (mock.mock.calls[n][1].signal as AbortSignal).aborted;

beforeEach(() => {
  errorToast.mockReset();
  history.chatId.set(undefined);
});

afterEach(() => {
  history.chatId.set(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals(); // fetch
});

describe('request', () => {
  it('starts idle', () => {
    expect(state(render())).toStrictEqual({ enhancingPrompt: false, promptEnhanced: false });
  });

  it('posts draft, model, provider and keys in the endpoint’s schema', async () => {
    const fetchMock = installFetch(async () => okStream(chop('better', 64)));

    await enhance(render(), 'make a weather widget', { Contoso: 'key-9' });

    expect(fetchMock).toHaveBeenCalledOnce();

    const [url, init] = fetchMock.mock.calls[0];
    const sent = schemas.enhancerRequestSchema.parse(JSON.parse(init.body as string));

    expect(url).toBe(ENHANCER_ROUTE);
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(sent).toMatchObject({ message: 'make a weather widget', model: 'model-x', apiKeys: { Contoso: 'key-9' } });
    expect(sent.provider.name).toBe('Contoso');
    expect(sent.projectId).toBeUndefined();
  });

  it('includes the open project id', async () => {
    const fetchMock = installFetch(async () => okStream(chop('fine', 2)));
    history.chatId.set('proj-7');

    await enhance(render(), 'x');

    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).projectId).toBe('proj-7');
  });

  it('is busy until the reply has been read, then reports success', async () => {
    const reply = deferred<Response>();
    installFetch(() => reply.promise);

    const hook = render();

    let run: Promise<void> = Promise.resolve();

    RTL.act(() => {
      run = hook.result.current.enhancePrompt('x', () => undefined, 'm', PROVIDER);
    });

    expect(state(hook).enhancingPrompt).toBe(true);

    await RTL.act(async () => {
      reply.resolve(okStream(chop('reply', 2)));
      await run;
    });

    expect(state(hook)).toStrictEqual({ enhancingPrompt: false, promptEnhanced: true });
  });
});

describe('streaming into the box', () => {
  it('ends on the whole reply and only shows its prefixes, however bytes are split', async () => {
    const hook = render();

    await fc.assert(
      fc.asyncProperty(
        fc.string({ unit: 'grapheme-composite', maxLength: 20 }),
        fc.integer({ min: 1, max: 7 }),
        async (tail, size) => {
          const full = `Ünïcode ✨ ${tail}`;
          installFetch(async () => okStream(chop(full, size)));

          const written = await enhance(hook, 'x');

          expect(written.at(-1)).toBe(full);
          written.forEach((value) => expect(full.startsWith(value)).toBe(true));
          expect(state(hook)).toStrictEqual({ enhancingPrompt: false, promptEnhanced: true });
        },
      ),
      { numRuns: 20 },
    );

    hook.unmount();
  });

  it('never writes a whitespace-only reply', async () => {
    installFetch(async () => okStream([new Uint8Array(), ...chop(' \n\t ', 2)]));

    const hook = render();

    expect(await enhance(hook, 'x')).toStrictEqual([]);
    expect(state(hook).promptEnhanced).toBe(false);
    expect(errorToast).not.toHaveBeenCalled();
  });

  it('holds leading spaces until visible text arrives, then keeps them', async () => {
    installFetch(async () => okStream([utf8.encode('  '), utf8.encode('ok')]));

    expect(await enhance(render(), 'x')).toStrictEqual(['  ok']);
  });

  it('keeps a leading byte-order mark in the text', async () => {
    const bom = '﻿';
    installFetch(async () => okStream([utf8.encode(`${bom}hola`)]));

    const hook = render();

    expect(await enhance(hook, 'x')).toStrictEqual([`${bom}hola`]);
    expect(state(hook).promptEnhanced).toBe(true);
  });

  it('withholds a possible start of the rate-limit marker until it is ruled out', async () => {
    const partial = stream.RATE_LIMIT_STREAM_MARKER.slice(0, 4);
    installFetch(async () => okStream([utf8.encode(`alpha ${partial}`), utf8.encode(' beta')]));

    expect(await enhance(render(), 'x')).toStrictEqual(['alpha ', `alpha ${partial} beta`]);
  });

  it.each([
    ['a truncated multi-byte character', [utf8.encode('good '), new Uint8Array([0xe2, 0x82])]],
    ['invalid UTF-8', [new Uint8Array([0x61, 0xc3, 0x28])]],
  ])('fails on %s and restores the draft', async (_what, pieces) => {
    installFetch(async () => okStream(pieces));

    const hook = render();
    const written = await enhance(hook, 'typed text');

    expect(written.at(-1)).toBe('typed text');
    expect(state(hook).promptEnhanced).toBe(false);
    expect(errorToast).toHaveBeenCalledOnce();
  });
});

describe('failures', () => {
  const failureModes = {
    offline: (): Response => {
      throw new TypeError('Failed to fetch');
    },
    badGateway: () => jsonError(502, { message: 'upstream down' }),
    noBody: () => new Response(null, { status: 204 }),
    dropped: () => {
      let pulls = 0;

      const body = new ReadableStream<Uint8Array>({
        pull(ctrl) {
          pulls += 1;

          if (pulls === 1) {
            ctrl.enqueue(utf8.encode('half an ans'));
          } else {
            ctrl.error(new Error('connection reset'));
          }
        },
      });

      return new Response(body);
    },
  };

  it('every failure leaves the typed draft as the final value', async () => {
    const hook = render();
    const modes = Object.keys(failureModes) as Array<keyof typeof failureModes>;

    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 30 }), fc.constantFrom(...modes), async (draft, mode) => {
        installFetch(async () => failureModes[mode]());

        const written = await enhance(hook, draft);

        expect(written.at(-1)).toBe(draft);
        expect(state(hook)).toStrictEqual({ enhancingPrompt: false, promptEnhanced: false });
      }),
      { numRuns: 20 },
    );

    hook.unmount();
  });

  it('shows the endpoint’s message in the toast', async () => {
    installFetch(async () => jsonError(400, { message: 'Model not allowed' }));

    await enhance(render(), 'x');

    expect(errorToast.mock.calls).toStrictEqual([['Unable to enhance prompt: Model not allowed']]);
  });

  it.each([
    ['plain HTML', () => new Response('<p>oops</p>', { status: 500 }), 500],
    ['JSON with a non-text message', () => jsonError(503, { message: { nested: true } }), 503],
  ])('falls back to the HTTP status for %s', async (_what, respond, status) => {
    installFetch(async () => respond());

    await enhance(render(), 'x');

    expect(errorToast.mock.calls).toStrictEqual([
      [`Unable to enhance prompt: Prompt enhancement failed (HTTP ${status})`],
    ]);
  });

  it('shows the single rate-limit toast for 429, rate-limit text, or the marker split anywhere', async () => {
    const hook = render();
    const marker = stream.RATE_LIMIT_STREAM_MARKER;

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('status', 'text', 'inline'),
        fc.integer({ min: 1, max: marker.length }),
        async (mode, size) => {
          errorToast.mockReset();
          installFetch(async () => {
            if (mode === 'status') {
              return new Response('slow down', { status: 429 });
            }

            if (mode === 'text') {
              return jsonError(400, { message: 'Rate limit exceeded for this key' });
            }

            return okStream(chop(`partial ${marker}`, size));
          });

          const draft = `draft-${mode}-${size}`;
          const written = await enhance(hook, draft);

          expect(written.at(-1)).toBe(draft);
          expect(errorToast.mock.calls).toStrictEqual([[stream.RATE_LIMITED_MESSAGE]]);
          expect(state(hook).promptEnhanced).toBe(false);
        },
      ),
      { numRuns: 24 },
    );

    hook.unmount();
  });

  it('quietly gives up after two silent minutes and restores the draft', async () => {
    vi.useFakeTimers();
    installFetch(async (_url, init) => {
      const pending = openEnded('working');
      init.signal?.addEventListener('abort', () => pending.breakWith(init.signal?.reason), { once: true });

      return pending.response;
    });

    const hook = render();
    const write = vi.fn<(value: string) => void>();

    let run: Promise<void> = Promise.resolve();

    await RTL.act(async () => {
      run = hook.result.current.enhancePrompt('keep me', write, 'm', PROVIDER);
    });

    await RTL.act(() => vi.advanceTimersByTimeAsync(119_000));
    expect(state(hook).enhancingPrompt).toBe(true);

    await RTL.act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await run;
    });

    expect(write.mock.lastCall).toStrictEqual(['keep me']);
    expect(state(hook)).toStrictEqual({ enhancingPrompt: false, promptEnhanced: false });
    expect(errorToast).not.toHaveBeenCalled();
  });

  it('a reply that keeps streaming is not cut off by the quiet limit', async () => {
    vi.useFakeTimers();

    let ctrl: ReadableStreamDefaultController<Uint8Array> | undefined;
    installFetch(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          ctrl = c;
        },
      });

      return new Response(body);
    });

    const hook = render();
    const write = vi.fn<(value: string) => void>();

    let run: Promise<void> = Promise.resolve();

    await RTL.act(async () => {
      run = hook.result.current.enhancePrompt('draft', write, 'm', PROVIDER);
    });

    for (const word of ['one ', 'two ', 'three']) {
      await RTL.act(async () => {
        await vi.advanceTimersByTimeAsync(90_000);
        ctrl?.enqueue(utf8.encode(word));
        await vi.advanceTimersByTimeAsync(0);
      });
    }

    await RTL.act(async () => {
      ctrl?.close();
      await run;
    });

    expect(write.mock.lastCall).toStrictEqual(['one two three']);
    expect(state(hook).promptEnhanced).toBe(true);
  });
});

describe('cancellation', () => {
  it('an overtaken request is aborted and never writes', async () => {
    const replies = [deferred<Response>(), deferred<Response>()];

    let n = 0;

    const fetchMock = installFetch(() => replies[n++].promise);

    const hook = render();
    const write = vi.fn<(value: string) => void>();

    let first: Promise<void> = Promise.resolve();
    let second: Promise<void> = Promise.resolve();

    RTL.act(() => {
      first = hook.result.current.enhancePrompt('one', write, 'm', PROVIDER);
      second = hook.result.current.enhancePrompt('two', write, 'm', PROVIDER);
    });

    expect([aborted(fetchMock, 0), aborted(fetchMock, 1)]).toStrictEqual([true, false]);

    await RTL.act(async () => {
      replies[0].resolve(okStream(chop('stale', 2)));
      await first;
    });

    expect(write).not.toHaveBeenCalled();
    expect(state(hook).enhancingPrompt).toBe(true);
    expect(errorToast).not.toHaveBeenCalled();

    await RTL.act(async () => {
      replies[1].resolve(okStream(chop('fresh', 2)));
      await second;
    });

    const values = write.mock.calls.map(([value]) => value);
    expect(values.at(-1)).toBe('fresh');
    expect(values.includes('stale')).toBe(false);
    expect(state(hook).promptEnhanced).toBe(true);
  });

  it('reset aborts a reply mid-stream and nothing is written afterwards', async () => {
    const pending = openEnded('par');
    const fetchMock = installFetch(async () => pending.response);

    const hook = render();
    const write = vi.fn<(value: string) => void>();

    let run: Promise<void> = Promise.resolve();

    await RTL.act(async () => {
      run = hook.result.current.enhancePrompt('my draft', write, 'm', PROVIDER);
    });

    expect(write.mock.calls).toStrictEqual([['par']]);

    RTL.act(() => hook.result.current.resetEnhancer());

    expect(aborted(fetchMock, 0)).toBe(true);
    expect(state(hook).enhancingPrompt).toBe(false);

    await RTL.act(async () => {
      pending.breakWith(new Error('closed'));
      await run;
    });

    expect(write).toHaveBeenCalledOnce();
    expect(state(hook)).toStrictEqual({ enhancingPrompt: false, promptEnhanced: false });
    expect(errorToast).not.toHaveBeenCalled();
  });

  it('unmounting aborts the request in flight', () => {
    const fetchMock = installFetch(() => new Promise<Response>(() => undefined));
    const hook = render();

    RTL.act(() => {
      void hook.result.current.enhancePrompt('x', () => undefined, 'm', PROVIDER);
    });
    hook.unmount();

    expect(aborted(fetchMock, 0)).toBe(true);
  });
});

describe('undo', () => {
  it('puts back the pre-enhancement draft once', async () => {
    installFetch(async () => okStream(chop('polished', 3)));

    const hook = render();
    await enhance(hook, 'rough');
    expect(state(hook).promptEnhanced).toBe(true);

    const write = vi.fn<(value: string) => void>();
    RTL.act(() => hook.result.current.undoEnhancement(write));
    RTL.act(() => hook.result.current.undoEnhancement(write));

    expect(write.mock.calls).toStrictEqual([['rough']]);
    expect(state(hook).promptEnhanced).toBe(false);
  });

  it('after a reset there is nothing to undo', async () => {
    installFetch(async () => okStream(chop('polished', 3)));

    const hook = render();
    await enhance(hook, 'rough');
    RTL.act(() => hook.result.current.resetEnhancer());

    const write = vi.fn<(value: string) => void>();
    RTL.act(() => hook.result.current.undoEnhancement(write));

    expect(write).not.toHaveBeenCalled();
    expect(state(hook)).toStrictEqual({ enhancingPrompt: false, promptEnhanced: false });
  });
});
