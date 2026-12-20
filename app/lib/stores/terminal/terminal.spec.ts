import { expect, it, vi } from 'vitest';
import { TerminalStore } from './terminal';
import type { ProjectRuntime } from '~/lib/devr-runtime/types';
import type { ITerminal } from '~/types/terminal';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('~/utils/shell', () => ({ newShellProcess: spawn, newDevrShellProcess: () => ({}) }));

it('stops a late shell without disturbing the new session on the same display', async () => {
  const store = new TerminalStore(Promise.resolve({} as ProjectRuntime));
  const screen = {} as ITerminal;
  const old = { kill: vi.fn(), resize: vi.fn() };
  const current = { kill: vi.fn(), resize: vi.fn() };

  let release!: () => void;
  spawn
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = () => resolve(old);
      }),
    )
    .mockResolvedValueOnce(current);

  const opening = store.attachTerminal(screen);
  await Promise.resolve();
  await store.detachTerminal(screen);
  await store.attachTerminal(screen);
  release();
  await opening;
  store.onTerminalResize(80, 20);
  expect(old.kill).toHaveBeenCalledOnce();
  expect(old.resize).not.toHaveBeenCalled();
  expect(current.resize).toHaveBeenCalledWith({ cols: 80, rows: 20 });
  expect(current.kill).not.toHaveBeenCalled();
});
