// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { prefetchComponent } from './prefetch';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('loads the chunk when the browser is idle', () => {
  let idle: (() => void) | undefined;
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => (idle = callback));

  const load = vi.fn(async () => 'chunk');
  prefetchComponent(load);

  expect(load).not.toHaveBeenCalled();
  idle!();

  return vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
});

it('falls back to a timer and swallows a failed load', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('requestIdleCallback', undefined);

  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);

  const load = vi.fn(() => Promise.reject(new Error('offline')));
  prefetchComponent(load);
  await vi.advanceTimersByTimeAsync(5);
  await Promise.resolve();

  process.off('unhandledRejection', unhandled);
  expect(load).toHaveBeenCalledOnce();
  expect(unhandled).not.toHaveBeenCalled();
});
