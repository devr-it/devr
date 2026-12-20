import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatSaveQueue } from './chatSaveQueue';

const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
};

describe('createChatSaveQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs final saves one after another, in order', async () => {
    const queue = createChatSaveQueue();
    const order: string[] = [];

    let release!: () => void;

    const first = queue.submit(
      () => new Promise<void>((resolve) => (release = resolve)).then(() => void order.push('a')),
      false,
    );

    const second = queue.submit(async () => void order.push('b'), false);

    await flush();
    expect(order).toEqual([]);

    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['a', 'b']);
  });

  it('keeps going after a failed save and reports the failure to its caller', async () => {
    const queue = createChatSaveQueue();
    const failed = queue.submit(() => Promise.reject(new Error('disk full')), false);
    const next = vi.fn(async () => undefined);

    await expect(failed).rejects.toThrow('disk full');
    await queue.submit(next, false);
    expect(next).toHaveBeenCalledOnce();
  });

  it('spaces streaming saves out and keeps only the newest waiting sample', async () => {
    const queue = createChatSaveQueue();
    const saved: number[] = [];
    const sample = (n: number) => () => Promise.resolve(void saved.push(n));

    await queue.submit(sample(1), true);
    expect(saved).toEqual([1]);

    const second = queue.submit(sample(2), true);
    const third = queue.submit(sample(3), true);

    await second; // settled as soon as the newer sample took its place
    expect(saved).toEqual([1]);

    await vi.advanceTimersByTimeAsync(750);
    await third;
    expect(saved).toEqual([1, 3]);
  });

  it('drops a waiting streaming save when the final save arrives', async () => {
    const queue = createChatSaveQueue();
    const saved: string[] = [];

    await queue.submit(async () => void saved.push('stream-1'), true);

    const waiting = queue.submit(async () => void saved.push('stream-2'), true);
    await queue.submit(async () => void saved.push('final'), false);
    await waiting;

    await vi.advanceTimersByTimeAsync(2000);
    expect(saved).toEqual(['stream-1', 'final']);
  });
});

it('saves the final state even when an in-flight checkpoint fails', async () => {
  const queue = createChatSaveQueue();

  let reject!: (reason: Error) => void;

  const checkpoint = queue.submit(
    () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
    true,
  );
  await flush();

  const save = vi.fn(async () => undefined);
  const final = queue.submit(save, false);
  expect(save).not.toHaveBeenCalled();
  reject(new Error('write failed'));
  await expect(checkpoint).rejects.toThrow('write failed');
  await final;
  expect(save).toHaveBeenCalledOnce();
});
