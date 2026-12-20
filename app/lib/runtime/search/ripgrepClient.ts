import type { RipgrepOptions, searchWithRipgrep as engine } from './ripgrep';

type Request = Omit<RipgrepOptions, 'signal'>;
type Results = Awaited<ReturnType<typeof engine>>;
type Reply = { success: true; result: Results } | { success: false; error?: string };

let supported = true;

const cancelled = () => new DOMException('Search was cancelled.', 'AbortError');

/** Only infrastructure failures select inline execution. A query error is final. */
async function runWorker(input: Request, signal?: AbortSignal): Promise<Results | undefined> {
  let worker: Worker;

  try {
    worker = new Worker(new URL('./ripgrep.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return undefined;
  }

  let cancel!: () => void;

  try {
    return await new Promise<Results | undefined>((resolve, reject) => {
      cancel = () => reject(cancelled());

      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (data?.success && data.result) {
          resolve(data.result);
        } else {
          reject(new Error((data?.success === false && data.error) || 'Ripgrep search failed.'));
        }
      };
      worker.onerror = () => resolve(undefined);
      worker.onmessageerror = () => reject(new Error('Cannot decode search results.'));
      signal?.addEventListener('abort', cancel, { once: true });

      if (signal?.aborted) {
        cancel();
      } else {
        worker.postMessage(input);
      }
    });
  } finally {
    signal?.removeEventListener('abort', cancel);
    worker.terminate();
  }
}

export async function searchWithRipgrep(input: Request, signal?: AbortSignal): Promise<Results> {
  if (signal?.aborted) {
    throw cancelled();
  }

  if (supported) {
    const results = await runWorker(input, signal);

    if (results) {
      return results;
    }

    if (signal?.aborted) {
      throw cancelled();
    }

    supported = false;
  }

  const inline = await import('./ripgrep');

  if (signal?.aborted) {
    throw cancelled();
  }

  return inline.searchWithRipgrep({ ...input, signal });
}
