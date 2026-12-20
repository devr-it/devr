import * as fc from 'fast-check';
import { vi, expect, it as scenario, describe as group, afterEach as cleanup } from 'vitest';
import * as runnerModule from './action-runner';
import type { ProjectRuntime as Box } from '~/lib/devr-runtime/types';
import * as locks from '~/lib/persistence/file-locks';
import type { DevrAction, ActionAlert } from '~/types/actions';
import type { ExecutionResult, DevrShell } from '~/utils/shell';

const ROOT = '/home/sandbox-root';
const ok = (output = ''): ExecutionResult => ({ output, exitCode: 0 });
const missing = () => Promise.reject(new Error('no such entry'));

type FsOverrides = Partial<Record<'mkdir' | 'writeFile' | 'readFile' | 'readdir', ReturnType<typeof vi.fn>>>;

/** A fake runtime file system; reads fail by default so every path looks absent. */
function fakeBox(overrides: FsOverrides = {}) {
  const files = {
    mkdir: vi.fn(async () => undefined),
    writeFile: vi.fn(async () => undefined),
    readFile: vi.fn(missing),
    readdir: vi.fn(missing),
    ...overrides,
  };

  return { box: { workdir: ROOT, fs: files } as unknown as Box, files };
}

type Executor = (line: string, abort?: () => void) => Promise<ExecutionResult>;

/** A fake terminal that hands every command line to `respond`. */
function fakeTerminal(respond: Executor = async () => ok()) {
  const run = vi.fn((_session: string, line: string, stop: { onAbort?: () => void; signal?: AbortSignal } = {}) =>
    respond(line, stop.onAbort),
  );

  const terminal = { ready: async () => undefined, run, terminal: {}, process: {} };

  return { terminal: terminal as unknown as DevrShell, run };
}

let counter = 0;

function wrap(definition: DevrAction) {
  counter += 1;

  return { artifactId: 'art-x', messageId: 'msg-x', actionId: `act-${counter}`, action: definition };
}

type Wrapped = ReturnType<typeof wrap>;

function harness(parts: { box?: Box; terminal?: DevrShell } = {}) {
  const raised: ActionAlert[] = [];

  const runner = new runnerModule.ActionRunner(
    Promise.resolve(parts.box ?? fakeBox().box),
    () => parts.terminal ?? fakeTerminal().terminal,
    (alert) => void raised.push(alert),
  );

  const stateOf = (item: Wrapped) => runner.actions.get()[item.actionId];

  /** Adds and fully runs an action. */
  const go = async (item: Wrapped, streaming = false) => {
    runner.addAction(item);
    await runner.runAction(item, streaming);
  };

  return { runner, raised, stateOf, go, halt: () => runner.abortAllActions() };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

cleanup(() => {
  locks.clearAllLocksForChat('default');
  vi.useRealTimers();
});

group('writing files', () => {
  scenario('treats relative and project-absolute paths alike and makes the parent folder', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/), { maxLength: 3 }),
        fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/),
        fc.string({ maxLength: 40 }),
        async (dirs, stem, body) => {
          const relative = [...dirs, `${stem}.md`].join('/');

          for (const written of [relative, `${ROOT}/${relative}`]) {
            const { box, files } = fakeBox();
            const { go, stateOf } = harness({ box });
            const item = wrap({ type: 'file', filePath: written, content: body });

            await go(item);

            expect(files.writeFile.mock.calls).toStrictEqual([[relative, body]]);
            expect(stateOf(item)).toMatchObject({ status: 'complete', executed: true });
            expect(files.mkdir.mock.calls).toStrictEqual(dirs.length ? [[dirs.join('/'), { recursive: true }]] : []);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  scenario.each([
    ['creating the folder fails', { mkdir: vi.fn(async () => Promise.reject(new Error('read-only volume'))) }, 0],
    ['writing the file fails', { writeFile: vi.fn(async () => Promise.reject(new Error('quota exceeded'))) }, 1],
  ])('records a failure but raises no alert when %s', async (_label, overrides, writes) => {
    const { box, files } = fakeBox(overrides);
    const { go, stateOf, raised } = harness({ box });
    const item = wrap({ type: 'file', filePath: 'lib/deep/x.ts', content: 'export {};' });

    await go(item);

    expect(stateOf(item)).toMatchObject({ status: 'failed', error: expect.stringMatching(/read-only|quota/) });
    expect(files.writeFile).toHaveBeenCalledTimes(writes);
    expect(raised).toHaveLength(0);
  });

  scenario.each([
    ['escaping the project', '../../etc/passwd', /leaves the project folder/],
    ['an absolute path elsewhere', '/var/tmp/out.txt', /leaves the project folder/],
    ['an empty path', '', /has no filePath/],
  ])('refuses %s', async (_label, filePath, reason) => {
    const { box, files } = fakeBox();
    const { go, stateOf } = harness({ box });
    const item = wrap({ type: 'file', filePath, content: 'nope' });

    await go(item);

    expect(stateOf(item)).toMatchObject({ status: 'failed', error: expect.stringMatching(reason) });
    expect(files.writeFile).not.toHaveBeenCalled();
  });

  scenario('leaves locked files and files under a locked folder alone', async () => {
    locks.addLockedFile('default', `${ROOT}/lib/core.ts`);
    locks.addLockedFolder('default', `${ROOT}/secrets`);

    const { box, files } = fakeBox();
    const { go, stateOf } = harness({ box });
    const direct = wrap({ type: 'file', filePath: 'lib/core.ts', content: 'edited' });
    const nested = wrap({ type: 'file', filePath: `${ROOT}/secrets/keys.json`, content: '[]' });
    const open = wrap({ type: 'file', filePath: 'lib/open.ts', content: 'fine' });

    await go(direct);
    await go(nested);
    await go(open);

    expect(stateOf(direct)).toMatchObject({ status: 'failed', error: 'File is locked: lib/core.ts' });
    expect(stateOf(nested)).toMatchObject({
      status: 'failed',
      error: `File is locked by ${ROOT}/secrets: secrets/keys.json`,
    });
    expect(stateOf(open).status).toBe('complete');
    expect(files.writeFile.mock.calls).toStrictEqual([['lib/open.ts', 'fine']]);
  });

  scenario('writes each streamed sample, completes on the final run, then ignores repeats', async () => {
    const { box, files } = fakeBox();
    const { runner, stateOf } = harness({ box });
    const item = wrap({ type: 'file', filePath: 'notes.txt', content: 'draft' });

    runner.addAction(item);
    await runner.runAction(item, true);
    expect(stateOf(item)).toMatchObject({ status: 'running', executed: false });

    const finalVersion = { ...item, action: { ...item.action, content: 'draft, finished' } };
    await runner.runAction(finalVersion);
    expect(stateOf(item)).toMatchObject({ status: 'complete', executed: true, content: 'draft, finished' });

    await runner.runAction(finalVersion);
    expect(files.writeFile.mock.calls).toStrictEqual([
      ['notes.txt', 'draft'],
      ['notes.txt', 'draft, finished'],
    ]);
  });
});

group('queue and lifecycle', () => {
  scenario('adds an action only once, first pending and then running when nothing is ahead', async () => {
    const { runner, stateOf } = harness();
    const item = wrap({ type: 'file', filePath: 'one.ts', content: '1' });

    runner.addAction(item);
    runner.addAction({ ...item, action: { type: 'file', filePath: 'two.ts', content: '2' } });
    expect(stateOf(item)).toMatchObject({ status: 'pending', executed: false, filePath: 'one.ts' });

    await tick();
    expect(stateOf(item).status).toBe('running');
  });

  scenario('waits for the previous action before starting the next one', async () => {
    const trail: string[] = [];
    const gate = Promise.withResolvers<ExecutionResult>();
    const { box, files } = fakeBox();
    files.writeFile.mockImplementation(async (name: string) => void trail.push(`wrote:${name}`));

    const { terminal } = fakeTerminal((line) => {
      trail.push(`ran:${line}`);
      return gate.promise;
    });

    const { runner, stateOf } = harness({ box, terminal });
    const install = wrap({ type: 'shell', content: 'pnpm install' });
    const later = wrap({ type: 'file', filePath: 'b.ts', content: 'b' });

    runner.addAction(install);
    runner.addAction(later);

    const both = Promise.all([runner.runAction(install), runner.runAction(later)]);
    await tick();

    expect(trail).toStrictEqual(['ran:pnpm install']);
    expect(stateOf(later).executed).toBe(true);

    gate.resolve(ok('done'));
    await both;

    expect(trail).toStrictEqual(['ran:pnpm install', 'wrote:b.ts']);
    expect(stateOf(install).status).toBe('complete');
  });

  scenario('aborting stops pending and running work but keeps finished results', async () => {
    const gate = Promise.withResolvers<ExecutionResult>();
    const { terminal } = fakeTerminal(() => gate.promise);
    const { box, files } = fakeBox();
    const { runner, stateOf, halt } = harness({ box, terminal });
    const finished = wrap({ type: 'file', filePath: 'first.ts', content: '' });
    const busy = wrap({ type: 'shell', content: 'pnpm test' });
    const queued = wrap({ type: 'file', filePath: 'third.ts', content: '' });

    [finished, busy, queued].forEach((item) => runner.addAction(item));
    await runner.runAction(finished);

    const busyRun = runner.runAction(busy);
    await tick();
    halt();
    gate.resolve({ output: 'stopped', exitCode: 130 });
    await busyRun;
    await runner.runAction(queued);

    expect([finished, busy, queued].map((item) => stateOf(item).status)).toStrictEqual([
      'complete',
      'aborted',
      'aborted',
    ]);
    expect(files.writeFile).toHaveBeenCalledTimes(1);
  });

  scenario('an individually aborted action never runs', async () => {
    const { box, files } = fakeBox();
    const { runner, stateOf } = harness({ box });
    const item = wrap({ type: 'file', filePath: 'skip.ts', content: 's' });

    runner.addAction(item);
    stateOf(item).abort();
    await runner.runAction(item);

    expect(stateOf(item).status).toBe('aborted');
    expect(files.writeFile).not.toHaveBeenCalled();
  });

  scenario('rejects running an action that was never added', async () => {
    const { runner } = harness();

    await expect(runner.runAction(wrap({ type: 'shell', content: 'pwd' }))).rejects.toThrow(/No build action/);
  });
});

group('shell commands', () => {
  scenario('runs in the terminal under the runner id and completes on a zero exit', async () => {
    const { terminal, run } = fakeTerminal();
    const { runner, go, stateOf, raised } = harness({ terminal });
    const item = wrap({ type: 'shell', content: 'pnpm lint' });

    await go(item);

    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]).toStrictEqual([
      runner.runnerId.get(),
      'pnpm lint',
      { onAbort: expect.any(Function), signal: expect.any(AbortSignal) },
    ]);
    expect(stateOf(item).status).toBe('complete');
    expect(raised).toHaveLength(0);
  });

  scenario('does nothing for a streamed sample of a command', async () => {
    const { terminal, run } = fakeTerminal();
    const { go, stateOf } = harness({ terminal });
    const item = wrap({ type: 'shell', content: 'pnpm lint' });

    await go(item, true);

    expect(run).not.toHaveBeenCalled();
    expect(stateOf(item).executed).toBe(false);
  });

  scenario('explains a missing command and raises an alert', async () => {
    const { terminal } = fakeTerminal(async () => ({ output: 'sh: command not found: ruby', exitCode: 127 }));
    const { go, stateOf, raised } = harness({ terminal });
    const item = wrap({ type: 'shell', content: 'ruby main.rb' });

    await go(item);

    expect(stateOf(item)).toMatchObject({ status: 'failed', error: 'Command Not Found' });
    expect(raised).toStrictEqual([
      {
        type: 'error',
        title: 'Command Failed',
        description: 'Command Not Found',
        content: expect.stringContaining("'ruby' is not available"),
      },
    ]);
  });

  scenario('reports the exit code when the failure has no known pattern', async () => {
    const { terminal } = fakeTerminal(async () => ({ output: 'weird problem', exitCode: 3 }));
    const { go, stateOf, raised } = harness({ terminal });
    const item = wrap({ type: 'shell', content: 'make all' });

    await go(item);

    expect(stateOf(item)).toMatchObject({ status: 'failed', error: 'Command Failed (exit code: 3)' });
    expect(raised[0]?.content).toContain('Output: weird problem');
  });

  scenario('fails quietly when the terminal never got a shell process', async () => {
    const bare = { ready: async () => undefined, run: vi.fn() } as unknown as DevrShell;
    const { go, stateOf, raised } = harness({ terminal: bare });
    const item = wrap({ type: 'shell', content: 'pwd' });

    await go(item);

    expect(stateOf(item)).toMatchObject({ status: 'failed', error: 'The Devr terminal is not available' });
    expect(raised).toHaveLength(0);
  });

  scenario.each([
    ['rm stale.log', 'rm -f stale.log', {}],
    ['rm kept.log', 'rm kept.log', { readFile: vi.fn(async () => 'contents') }],
    ['cd web && pnpm dev', 'mkdir -p web && cd web && pnpm dev', {}],
    ['cd lib', 'cd lib', { readdir: vi.fn(async () => []) }],
    ['cd fresh', 'mkdir -p fresh && cd fresh', {}],
    [`rm ${ROOT}/stale.log`, `rm -f ${ROOT}/stale.log`, {}],
    ['rm /opt/elsewhere.log', 'rm /opt/elsewhere.log', {}],
    ['rm -f already.log', 'rm -f already.log', {}],
    ['pnpm build', 'pnpm build', {}],
  ])('turns %j into %j before running it', async (written, expected, overrides) => {
    const { terminal, run } = fakeTerminal();
    const { box } = fakeBox(overrides);
    const { go } = harness({ box, terminal });

    await go(wrap({ type: 'shell', content: written }));

    expect(run.mock.calls[0][1]).toBe(expected);
  });
});

group('dev server start', () => {
  scenario('frees the queue after the settle window while the server keeps going', async () => {
    vi.useFakeTimers();

    const lifetime = Promise.withResolvers<ExecutionResult>();
    const { terminal } = fakeTerminal(() => lifetime.promise);
    const { box, files } = fakeBox();
    const { runner, stateOf } = harness({ box, terminal });
    const serve = wrap({ type: 'start', content: 'pnpm dev --port 5000' });
    const after = wrap({ type: 'file', filePath: 'after.ts', content: 'z' });

    runner.addAction(serve);
    runner.addAction(after);

    const both = Promise.all([runner.runAction(serve), runner.runAction(after)]);

    await vi.advanceTimersByTimeAsync(1990);
    expect(files.writeFile).toHaveBeenCalledTimes(0);

    await vi.advanceTimersByTimeAsync(10);
    await both;
    expect(files.writeFile).toHaveBeenCalledTimes(1);
    expect(stateOf(serve).status).toBe('running');

    lifetime.resolve(ok());
    await vi.advanceTimersByTimeAsync(0);
    expect(stateOf(serve).status).toBe('complete');
  });

  scenario('marks a crashing server failed, alerts, and does not hold the queue', async () => {
    vi.useFakeTimers();

    const { terminal } = fakeTerminal(async () => ({ output: 'Error: port 5000 in use', exitCode: 1 }));
    const { go, stateOf, raised } = harness({ terminal });
    const serve = wrap({ type: 'start', content: 'pnpm dev --port 5000' });

    await go(serve);

    expect(stateOf(serve)).toMatchObject({ status: 'failed', error: 'Failed To Start Application' });
    expect(raised).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(raised[0]?.title).toBe('Dev Server Failed');
    expect(raised[0]).toStrictEqual({
      ...raised[0],
      content: 'Error: port 5000 in use',
      description: 'Failed To Start Application',
      type: 'error',
    });
  });

  scenario('uses a placeholder when a crashing server printed nothing', async () => {
    vi.useFakeTimers();

    const { terminal } = fakeTerminal(async () => ({ output: '', exitCode: 2 }));
    const { go, raised } = harness({ terminal });

    await go(wrap({ type: 'start', content: 'pnpm preview' }));

    expect(raised[0]?.content).toBe('No Output Available');
  });

  scenario('records a server interrupted through its abort hook as aborted, with no alert', async () => {
    const { terminal } = fakeTerminal(async (_line, abort) => {
      abort?.();
      return { output: 'interrupted', exitCode: 130 };
    });

    const { go, stateOf, raised } = harness({ terminal });
    const serve = wrap({ type: 'start', content: 'pnpm dev' });

    await go(serve);

    expect(stateOf(serve).status).toBe('aborted');
    expect(raised).toHaveLength(0);
  });

  scenario('never launches a server cancelled while its terminal was still getting ready', async () => {
    vi.useFakeTimers();

    const readiness = Promise.withResolvers<void>();
    const launch = vi.fn();

    const slowTerminal = {
      ready: () => readiness.promise,
      run: launch,
      terminal: {},
      process: {},
    } as unknown as DevrShell;

    const { runner, stateOf, halt } = harness({ terminal: slowTerminal });
    const serve = wrap({ type: 'start', content: 'pnpm dev' });

    runner.addAction(serve);

    const pending = runner.runAction(serve);
    await vi.advanceTimersByTimeAsync(0);
    halt();
    readiness.resolve();
    await vi.advanceTimersByTimeAsync(2500);
    await pending;

    expect(launch).toHaveBeenCalledTimes(0);
    expect(stateOf(serve).status).toBe('aborted');
  });
});
