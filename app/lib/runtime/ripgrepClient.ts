import type { RipgrepOptions } from './ripgrep';

/*
 * Front door for project search. The WASM ripgrep engine normally runs in a
 * module worker so a large project never blocks typing. If the browser cannot
 * start that worker (some embedded and dev setups), every later search runs the
 * same engine in this thread; ripgrep.ts caps the work, so that stays bounded.
 */

type SearchInput = Omit<RipgrepOptions, 'signal'>;
type SearchOutput = Awaited<ReturnType<typeof import('./ripgrep').searchWithRipgrep>>;
type WorkerReply = { success: true; result: SearchOutput } | { success: false; error?: string };

/** The worker itself could not run, as opposed to the search failing inside it. */
class WorkerStartFailure extends Error {}

let inlineOnly = false;

const abortError = () => new DOMException('Search was cancelled.', 'AbortError');

async function searchInline(input: SearchInput, signal?: AbortSignal): Promise<SearchOutput> {
  const engine = await import('./ripgrep');
  return engine.searchWithRipgrep({ ...input, signal });
}

function searchInWorker(input: SearchInput, signal?: AbortSignal): Promise<SearchOutput> {
  return new Promise((resolve, reject) => {
    let worker: Worker;

    try {
      worker = new Worker(new URL('./ripgrep.worker.ts', import.meta.url), { type: 'module' });
    } catch (cause) {
      reject(new WorkerStartFailure(cause instanceof Error ? cause.message : String(cause)));
      return;
    }

    const stop = (settle: () => void) => {
      signal?.removeEventListener('abort', handleAbort);
      worker.terminate();
      settle();
    };

    function handleAbort() {
      stop(() => reject(abortError()));
    }

    signal?.addEventListener('abort', handleAbort, { once: true });

    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      stop(() => {
        if (data.success && data.result) {
          resolve(data.result);
        } else {
          reject(new Error((!data.success && data.error) || 'Ripgrep search failed.'));
        }
      });
    };

    worker.onerror = (event) => {
      const reason = event.error instanceof Error ? event.error.message : event.message;
      const where = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : '';
      stop(() => reject(new WorkerStartFailure(`${reason || 'Ripgrep worker failed.'}${where}`)));
    };

    worker.postMessage(input);
  });
}

export async function searchWithRipgrep(input: SearchInput, signal?: AbortSignal): Promise<SearchOutput> {
  if (signal?.aborted) {
    throw abortError();
  }

  if (inlineOnly) {
    return searchInline(input, signal);
  }

  try {
    return await searchInWorker(input, signal);
  } catch (failure) {
    const workerBroke = failure instanceof WorkerStartFailure && !signal?.aborted;

    if (!workerBroke) {
      throw failure;
    }

    inlineOnly = true;

    return searchInline(input, signal);
  }
}
