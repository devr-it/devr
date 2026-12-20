import * as fc from 'fast-check';
import { vi, expect, it as scenario, afterEach as cleanup } from 'vitest';

const engine = vi.hoisted(() => ({ inline: vi.fn() }));
vi.mock('./ripgrep', () => ({ searchWithRipgrep: engine.inline }));

type Behaviour = 'throw-on-create' | 'error-event' | 'reply-ok' | 'reply-fail' | 'silent';

interface FakeWorkerLog {
  created: number;
  terminated: number;
  posted: unknown[];
}

const emptyHits = (count = 0) => ({ matches: [], resultCount: count, truncated: false, exitCode: count ? 0 : 1 });

function installWorker(behaviour: Behaviour, payload?: unknown): FakeWorkerLog {
  const log: FakeWorkerLog = { created: 0, terminated: 0, posted: [] };

  class ScriptedWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: { message: string; error?: unknown; filename?: string }) => void;

    constructor() {
      log.created += 1;

      if (behaviour === 'throw-on-create') {
        throw new Error('workers are disabled here');
      }
    }

    terminate() {
      log.terminated += 1;
    }

    postMessage(message: unknown) {
      log.posted.push(message);
      void Promise.resolve().then(() => {
        if (behaviour === 'error-event') {
          this.onerror?.({ message: 'could not load module script' });
        } else if (behaviour === 'reply-ok') {
          this.onmessage?.({ data: { success: true, result: payload } });
        } else if (behaviour === 'reply-fail') {
          this.onmessage?.({ data: { success: false, error: payload } });
        }
      });
    }
  }

  vi.stubGlobal('Worker', ScriptedWorker);

  return log;
}

async function freshClient() {
  vi.resetModules();
  engine.inline.mockReset();

  return import('./ripgrepClient');
}

const sampleInput = (query: string) => ({ query, files: {}, projectRoot: '/workspace/app', limit: 7 });

cleanup(() => void vi.unstubAllGlobals());

scenario('falls back to the in-thread engine for good once the worker cannot start', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom<Behaviour>('throw-on-create', 'error-event'),
      fc.array(fc.string({ minLength: 1, maxLength: 12 }), { minLength: 2, maxLength: 5 }),
      async (behaviour, queries) => {
        const client = await freshClient();
        const log = installWorker(behaviour);

        for (const term of queries) {
          const answer = emptyHits(term.length);
          const controller: AbortController = new AbortController();
          engine.inline.mockResolvedValueOnce(answer);

          expect(await client.searchWithRipgrep(sampleInput(term), controller.signal)).toBe(answer);
          expect(engine.inline).toHaveBeenLastCalledWith({ ...sampleInput(term), signal: controller.signal });
        }

        expect(log.created).toBe(1);
        expect(log.terminated).toBe(behaviour === 'error-event' ? 1 : 0);
        expect(engine.inline).toHaveBeenCalledTimes(queries.length);
      },
    ),
    { numRuns: 20 },
  );
});

scenario('returns the worker result and never touches the in-thread engine when the worker answers', async () => {
  const client = await freshClient();
  const answer = emptyHits(3);
  const log = installWorker('reply-ok', answer);

  expect(await client.searchWithRipgrep(sampleInput('needle'))).toStrictEqual(answer);
  expect(await client.searchWithRipgrep(sampleInput('haystack'))).toStrictEqual(answer);
  expect(log.created).toBe(2);
  expect(log.terminated).toBe(2);
  expect(log.posted).toStrictEqual([sampleInput('needle'), sampleInput('haystack')]);
  expect(engine.inline).not.toHaveBeenCalled();
});

scenario('surfaces a failure reported by a running worker instead of falling back', async () => {
  const client = await freshClient();
  installWorker('reply-fail', 'regex parse error near (');

  await expect(client.searchWithRipgrep(sampleInput('('))).rejects.toThrow('regex parse error near (');
  expect(engine.inline).not.toHaveBeenCalled();
});

scenario('uses a generic message when the worker reports failure without details', async () => {
  const client = await freshClient();
  installWorker('reply-fail');

  await expect(client.searchWithRipgrep(sampleInput('x'))).rejects.toThrow(/search failed/i);
});

scenario('rejects with an AbortError before any work when the signal is already aborted', async () => {
  const client = await freshClient();
  const log = installWorker('reply-ok', emptyHits());
  const controller: AbortController = new AbortController();
  controller.abort();

  await expect(client.searchWithRipgrep(sampleInput('late'), controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(log.created).toBe(0);
  expect(engine.inline).not.toHaveBeenCalled();
});

scenario('stops the worker and rejects with an AbortError when cancelled mid-search', async () => {
  const client = await freshClient();
  const log = installWorker('silent');
  const controller: AbortController = new AbortController();

  const pending = client.searchWithRipgrep(sampleInput('slow'), controller.signal);
  controller.abort();

  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(log.terminated).toBe(1);
  expect(engine.inline).not.toHaveBeenCalled();
});

scenario('releases the worker even when posting the request fails synchronously', async () => {
  const client = await freshClient();
  const terminate = vi.fn();
  vi.stubGlobal(
    'Worker',
    class {
      terminate = terminate;
      postMessage() {
        throw new Error('transfer failed');
      }
    },
  );
  await expect(client.searchWithRipgrep(sampleInput('needle'))).rejects.toThrow('transfer failed');
  expect(terminate).toHaveBeenCalledOnce();
  expect(engine.inline).not.toHaveBeenCalled();
});
