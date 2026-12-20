import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionQueue } from './action-queue';

afterEach(() => vi.useRealTimers());

const deferred = () => {
  let resolve!: () => void;

  const promise = new Promise<void>((done) => (resolve = done));

  return { promise, resolve };
};

describe('ActionQueue', () => {
  it('reports a failure and keeps going; enqueue never rejects', async () => {
    const onError = vi.fn();
    const queue = new ActionQueue(onError);
    const order: number[] = [];

    const first = queue.enqueue(async () => {
      order.push(1);
      throw new Error('boom');
    });
    queue.enqueue(async () => {
      order.push(2);
    });

    await expect(first).resolves.toBeUndefined();
    await queue.drain();

    expect(order).toEqual([1, 2]);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('hands results and errors of mutations to the caller without breaking the chain', async () => {
    const queue = new ActionQueue(vi.fn());

    await expect(queue.enqueueWithResult(async () => 42)).resolves.toBe(42);
    await expect(queue.enqueueWithResult(async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    await expect(queue.enqueueWithResult(async () => 'after')).resolves.toBe('after');
  });

  it('runs only the last streamed sample per key after the quiet period', async () => {
    vi.useFakeTimers();

    const queue = new ActionQueue(vi.fn(), 100);
    const ran: string[] = [];

    for (const sample of ['a1', 'a2', 'a3']) {
      queue.coalesce('a', async () => void ran.push(sample));
      await vi.advanceTimersByTimeAsync(50);
    }

    queue.coalesce('b', async () => void ran.push('b1'));
    await vi.advanceTimersByTimeAsync(100);

    expect(ran).toEqual(['a3', 'b1']);
  });

  it('drops samples from an earlier epoch', async () => {
    vi.useFakeTimers();

    const queue = new ActionQueue(vi.fn(), 100);
    const ran = vi.fn(async () => undefined);

    queue.coalesce('a', ran);
    queue.nextEpoch();
    await vi.advanceTimersByTimeAsync(200);
    await queue.drain();

    expect(ran).not.toHaveBeenCalled();
    expect(queue.isCurrent(0)).toBe(false);
  });

  it('drain flushes pending samples and waits for them and for work queued while draining', async () => {
    const queue = new ActionQueue(vi.fn(), 10_000);
    const gate = deferred();
    const done: string[] = [];

    queue.coalesce('stream', async () => {
      await gate.promise;
      done.push('stream');
    });

    queue.enqueue(async () => {
      queue.enqueue(async () => void done.push('late'));
    });

    const draining = queue.drain();
    await Promise.resolve();
    gate.resolve();
    await draining;

    expect(done.toSorted()).toEqual(['late', 'stream']);
  });

  it('drainFiles waits only for work marked as touching files', async () => {
    const queue = new ActionQueue(vi.fn());
    const gate = deferred();
    const done: string[] = [];

    queue.enqueue(async () => void done.push('file'), { touchesFiles: true });

    const files = queue.drainFiles().then(() => done.push('files drained'));
    queue.enqueue(async () => {
      await gate.promise;
      done.push('shell');
    });

    await files;
    expect(done).toEqual(['file', 'files drained']);

    gate.resolve();
    await queue.drain();
    expect(done).toEqual(['file', 'files drained', 'shell']);
  });

  it('reports a failing streamed sample', async () => {
    const onError = vi.fn();
    const queue = new ActionQueue(onError, 10_000);

    queue.coalesce('a', async () => Promise.reject(new Error('stream failed')));
    await queue.drain();

    expect(onError).toHaveBeenCalledWith('Streamed action failed', expect.any(Error));
  });
});

it('reports a synchronous streamed failure and still drains later samples', async () => {
  const report = vi.fn();
  const queue = new ActionQueue(report);
  const error = new Error('stream unavailable');
  const next = vi.fn(async () => undefined);
  queue.coalesce('first', () => {
    throw error;
  });
  queue.coalesce('second', next);
  await queue.drain();
  expect(report).toHaveBeenCalledWith('Streamed action failed', error);
  expect(next).toHaveBeenCalledOnce();
});
