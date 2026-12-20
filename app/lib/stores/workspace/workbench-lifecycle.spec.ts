import * as fc from 'fast-check';
import * as nano from 'nanostores';
import { vi, it, expect, describe, afterEach, beforeEach, type Mock, type MockInstance } from 'vitest';
import * as wb from './workbench';
import type * as Parser from '~/lib/runtime/transcript/markup-decoder';
import type * as Actions from '~/types/actions';

/*
 * Lifecycle rules of WorkbenchStore: queue ordering, artifacts, aborts, action
 * routing and resets. Every collaborator is a recording stand-in, so only the
 * store's own decisions are under test.
 */

type RunnerDouble = {
  actions: nano.MapStore<Record<string, unknown>>;
  runAction: Mock<(...args: unknown[]) => Promise<void>>;
  addAction: Mock<(...args: unknown[]) => Promise<void>>;
  abortAllActions: Mock<() => void>;
  raise: (alert: Actions.ActionAlert) => void;
};

type FilesDouble = {
  getFile: Mock<(target: string) => unknown>;
  createFile: Mock<(target: string, content: unknown) => Promise<boolean>>;
  saveFile: Mock<(target: string, content: string) => Promise<void>>;
  isFileLocked: Mock<(target: string) => { locked: boolean }>;
  resetFileModifications: Mock<() => void>;
  reset: Mock<(opts?: unknown) => Promise<void>>;
};

const world = vi.hoisted(() => ({
  root: '/home/project',
  booted: { loaded: true },
  filesMade: [] as unknown[],
}));

vi.mock('~/lib/stores/conversation/active-chat', async () => {
  const stores = await import('nanostores');
  return { description: stores.atom<string | undefined>('untitled') };
});

vi.mock('~/lib/project-runtime', () => {
  const runtime = { workdir: world.root };
  return { projectRuntime: Promise.resolve(runtime), projectRuntimeState: world.booted };
});

vi.mock('~/lib/runtime/execution/action-runner', async () => {
  const stores = await import('nanostores');

  class RecordingRunner {
    actions = stores.map<Record<string, unknown>>({});
    runAction = vi.fn(async (..._args: unknown[]) => undefined);
    addAction = vi.fn(async (..._args: unknown[]) => undefined);
    abortAllActions = vi.fn();
    raise: (alert: unknown) => void;

    constructor(_runtime: unknown, _terminal: unknown, alertSink: (alert: unknown) => void) {
      this.raise = alertSink;
    }
  }

  return { ActionRunner: RecordingRunner };
});

vi.mock('./files', async () => {
  const stores = await import('nanostores');

  class RecordingFiles {
    files = stores.map({});
    getFile = vi.fn((_target: string): unknown => ({ type: 'file', content: '', isBinary: false }));
    createFile = vi.fn(async (_target: string, _content: unknown) => true);
    saveFile = vi.fn(async (_target: string, _content: string) => undefined);
    isFileLocked = vi.fn((_target: string) => ({ locked: false }));
    resetFileModifications = vi.fn();
    reset = vi.fn(async (_opts?: unknown) => undefined);

    constructor() {
      world.filesMade.push(this);
    }
  }

  return { FilesStore: RecordingFiles };
});

vi.mock('./editor', async () => {
  const stores = await import('nanostores');

  class RecordingEditor {
    documents = stores.map<Record<string, { value: string }>>({});
    currentDocument = stores.atom(undefined);
    selectedFile = stores.atom<string | undefined>(undefined);
    updateFile = vi.fn((_target: string, _text: string) => undefined);
    setDocuments = vi.fn((_entries: unknown) => undefined);
    setSelectedFile = vi.fn((next: string | undefined) => this.selectedFile.set(next));
  }

  return { EditorStore: RecordingEditor };
});

vi.mock('~/lib/stores/preview/previews', async () => {
  const stores = await import('nanostores');

  class RecordingPreviews {
    previews = stores.atom([]);
    reset = vi.fn();
  }

  return { PreviewsStore: RecordingPreviews };
});

vi.mock('~/lib/stores/terminal/terminal', async () => {
  const stores = await import('nanostores');

  class RecordingTerminals {
    devrTerminal = {
      executionState: stores.atom<{ sessionId: string; active: boolean } | undefined>(undefined),
      stop: vi.fn(async (_session: string) => undefined),
      terminal: { input: vi.fn() },
    };
  }

  return { TerminalStore: RecordingTerminals };
});

const WARNING: Actions.ActionAlert = {
  type: 'preview',
  title: 'Preview crashed',
  description: 'stack',
  content: 'trace',
};

/** A promise plus the function that resolves it. */
function gate() {
  let open: () => void = () => undefined;

  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });

  return { shut, open: () => open() };
}

function build() {
  const bench = new wb.WorkbenchStore();
  return { bench, files: world.filesMade.at(-1) as FilesDouble };
}

function withArtifact(bench: wb.WorkbenchStore, id: string, messageId = `message:${id}`) {
  bench.addArtifact({ id, messageId, title: `Title ${id}` } as Parser.ArtifactCallbackData);
  return bench.artifacts.get()[id].runner as unknown as RunnerDouble;
}

function writeAction(artifactId: string, actionId: string, filePath: string | undefined, content = 'payload') {
  return {
    artifactId,
    actionId,
    messageId: 'msg',
    action: { type: 'file', filePath, content },
  } as unknown as Parser.ActionCallbackData;
}

function shellAction(artifactId: string, actionId: string, content: string) {
  return { artifactId, actionId, messageId: 'msg', action: { type: 'shell', content } } as Parser.ActionCallbackData;
}

/** Registers an action with the runner so the store will consider it. */
function known(runner: RunnerDouble, data: Parser.ActionCallbackData) {
  runner.actions.setKey(data.actionId, data.action);
  return data;
}

let logged: MockInstance<typeof console.log>;

const loggedWith = (needle: string) => logged.mock.calls.filter((args) => args.join(' ').includes(needle)).length;

beforeEach(() => {
  world.booted.loaded = true;
  logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  logged.mockRestore();
  vi.useRealTimers();
});

describe('queue', () => {
  it('runs one task at a time in submission order, even when some fail', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), async (failures) => {
        const { bench } = build();
        const steps: string[] = [];

        let active = 0;
        logged.mockClear();

        failures.forEach((shouldFail, n) => {
          void bench.addToExecutionQueue(async () => {
            active += 1;
            expect(active).toBe(1);
            steps.push(`start:${n}`);
            await new Promise<void>((done) => setTimeout(done, 0));
            steps.push(`end:${n}`);
            active -= 1;

            if (shouldFail) {
              throw new Error(`boom ${n}`);
            }
          });
        });

        await bench.waitForExecutionQueue();

        expect(steps).toEqual(failures.flatMap((_f, n) => [`start:${n}`, `end:${n}`]));
        expect(loggedWith('Queued action failed')).toBe(failures.filter((f) => f).length);
      }),
      { numRuns: 20 },
    );
  });

  it('addToExecutionQueue resolves even if its task rejects', async () => {
    const { bench } = build();
    const outcome = bench.addToExecutionQueue(() => Promise.reject(new Error('rejected task')));

    expect(await outcome).toBeUndefined();
  });

  it('queueProjectMutation returns each task’s own value or error and keeps the order', async () => {
    const { bench } = build();
    const seen: string[] = [];

    void bench.addToExecutionQueue(async () => {
      seen.push('plain task');
    });

    const answer = bench.queueProjectMutation(async () => {
      seen.push('mutation');
      return 'forty-two';
    });

    const broken = bench.queueProjectMutation(() => Promise.reject(new Error('mutation broke')));
    const trailing = bench.queueProjectMutation(async () => 7);

    await expect(answer).resolves.toBe('forty-two');
    await expect(broken).rejects.toThrow('mutation broke');
    await expect(trailing).resolves.toBe(7);
    expect(seen).toEqual(['plain task', 'mutation']);
  });
});

describe('artifacts', () => {
  it('ignores a second registration of the same id and keeps arrival order', async () => {
    const { bench } = build();
    const firstRunner = withArtifact(bench, 'alpha');
    withArtifact(bench, 'beta');
    bench.addArtifact({ id: 'alpha', messageId: 'later', title: 'Again' } as Parser.ArtifactCallbackData);

    expect(bench.artifactIdList).toEqual(['alpha', 'beta']);
    expect(bench.artifacts.get().alpha).toMatchObject({ id: 'alpha', title: 'Title alpha', closed: false });
    expect(bench.firstArtifact?.runner).toBe(firstRunner);
  });

  it('patches a known artifact and does not invent unknown ones', async () => {
    const { bench } = build();
    withArtifact(bench, 'known');

    bench.updateArtifact({ artifactId: 'known' } as unknown as Parser.ArtifactCallbackData, { closed: true });
    bench.updateArtifact({ artifactId: 'phantom' } as unknown as Parser.ArtifactCallbackData, { closed: true });

    expect(bench.artifacts.get().known.closed).toBe(true);
    expect('phantom' in bench.artifacts.get()).toBe(false);
  });

  it('surfaces runner alerts only for live messages, and clearAlert removes them', async () => {
    const { bench } = build();
    bench.setReloadedMessages(['history-1']);

    const replayed = withArtifact(bench, 'replayed', 'history-1');
    const fresh = withArtifact(bench, 'fresh', 'live-1');

    replayed.raise(WARNING);
    expect(bench.actionAlert.get()).toBeUndefined();

    fresh.raise(WARNING);
    expect(bench.alert.get()).toStrictEqual(WARNING);

    bench.clearAlert();
    expect(bench.actionAlert.get()).toBeUndefined();
  });

  it('discards a delayed action alert from a previous workspace', async () => {
    const { bench } = build();
    const previous = withArtifact(bench, 'old');
    await bench.resetWorkbench();
    previous.raise(WARNING);
    expect(bench.alert.get()).toBeUndefined();
  });

  it('addAction forwards to the artifact’s runner via the queue', async () => {
    const { bench } = build();
    const runner = withArtifact(bench, 'host');
    const data = writeAction('host', 'w1', 'notes.md');

    bench.addAction(data);
    await bench.waitForExecutionQueue();

    expect(runner.addAction).toHaveBeenCalledTimes(1);
    expect(runner.addAction).toHaveBeenCalledWith(data);
  });

  it('_addAction rejects for an artifact id it has never seen', async () => {
    const { bench } = build();

    await expect(bench._addAction(writeAction('nobody', 'w', 'n.md'))).rejects.toThrow('Artifact not found: nobody');
  });
});

describe('stop button', () => {
  it('aborts each runner, sends Ctrl-C and clears the alert for any number of artifacts', async () => {
    const names = fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/), { maxLength: 6 });

    await fc.assert(
      fc.asyncProperty(names, async (ids) => {
        const { bench } = build();
        const runners = ids.map((id) => withArtifact(bench, id));
        bench.actionAlert.set(WARNING);

        bench.abortAllActions();

        runners.forEach((runner) => expect(runner.abortAllActions).toHaveBeenCalledTimes(1));
        expect(bench.devrTerminal.terminal?.input).toHaveBeenCalledWith('\u0003');
        expect(bench.actionAlert.get()).toBeUndefined();
      }),
      { numRuns: 15 },
    );
  });

  it('a terminal that throws on input does not stop the alert being cleared', async () => {
    const { bench } = build();
    const input = bench.devrTerminal.terminal!.input as Mock;
    input.mockImplementationOnce(() => {
      throw new Error('terminal detached');
    });
    bench.actionAlert.set(WARNING);

    expect(() => bench.abortAllActions()).not.toThrow();
    expect(bench.actionAlert.get()).toBeUndefined();
  });
});

describe('_runAction routing', () => {
  it('skips a path-less file action and warns about it only once', async () => {
    const { bench, files } = build();
    const runner = withArtifact(bench, 'host');
    const data = known(runner, writeAction('host', 'nopath', undefined));

    await bench._runAction(data);

    for (let i = 0; i < 6; i++) {
      await bench._runAction(data, true);
    }

    expect(runner.runAction).not.toHaveBeenCalled();
    expect(files.createFile).not.toHaveBeenCalled();
    expect(loggedWith('File action has no filePath')).toBe(1);
  });

  it('does nothing for actions the runner lacks or already executed', async () => {
    const { bench } = build();
    const runner = withArtifact(bench, 'host');
    runner.actions.setKey('finished', { type: 'shell', content: 'pwd', executed: true });

    await bench._runAction(shellAction('host', 'never-added', 'pwd'));
    await bench._runAction(shellAction('host', 'finished', 'pwd'));

    expect(runner.runAction).not.toHaveBeenCalled();
  });

  it('passes shell actions directly to the runner', async () => {
    const { bench } = build();
    const runner = withArtifact(bench, 'host');
    const data = known(runner, shellAction('host', 'sh', 'pnpm install'));

    await bench._runAction(data);

    expect(runner.runAction.mock.calls).toEqual([[data]]);
  });

  it('a file write opens the file, switches to code and resets change tracking', async () => {
    const { bench, files } = build();
    const runner = withArtifact(bench, 'host');
    const data = known(runner, writeAction('host', 'w', 'lib/index.js', 'module.exports = 1'));
    bench.selectWorkbenchView('preview');

    await bench._runAction(data);

    expect(bench.selectedFile.get()).toBe(`${world.root}/lib/index.js`);
    expect(bench.currentView.get()).toBe('code');
    expect(runner.runAction).toHaveBeenCalledWith(data);
    expect(files.resetFileModifications).toHaveBeenCalled();
  });

  it('registers a file the runtime watcher has not reported yet', async () => {
    const { bench, files } = build();
    const runner = withArtifact(bench, 'host');
    const data = known(runner, writeAction('host', 'w', 'brand-new.js', 'fresh'));
    files.getFile.mockReturnValue(undefined);

    await bench._runAction(data);

    expect(files.createFile).toHaveBeenCalledWith(`${world.root}/brand-new.js`, 'fresh');
  });

  it('respects a tab the person picked while samples stream', async () => {
    const { bench } = build();
    const runner = withArtifact(bench, 'host');
    const data = known(runner, writeAction('host', 'w', 'view.jsx', 'export const v = 1'));
    bench.selectWorkbenchView('data', { userInitiated: true });

    await bench._runAction(data, true);

    expect(bench.currentView.get()).toBe('data');
    expect(runner.runAction).toHaveBeenCalled();
    expect(runner.abortAllActions).not.toHaveBeenCalled();
  });

  it('never writes a locked file; only the final action reaches the runner', async () => {
    const { bench, files } = build();
    const runner = withArtifact(bench, 'host');
    const data = known(runner, writeAction('host', 'w', 'protected.js', 'clobber'));
    files.isFileLocked.mockReturnValue({ locked: true });

    await bench._runAction(data, true);
    expect(runner.runAction).not.toHaveBeenCalled();

    await bench._runAction(data);
    expect(runner.runAction.mock.calls).toEqual([[data]]);
    expect(files.createFile).not.toHaveBeenCalled();
    expect(bench.selectedFile.get()).toBeUndefined();
  });

  it('throws for a file path that climbs out of the project', async () => {
    const { bench } = build();
    const runner = withArtifact(bench, 'host');
    const data = known(runner, writeAction('host', 'w', '../../../root/.ssh/keys'));

    await expect(bench._runAction(data)).rejects.toThrow(/leaves the project folder/);
  });

  it('merges streamed samples of the same action and runs just the newest', async () => {
    vi.useFakeTimers();

    const { bench } = build();
    const runner = withArtifact(bench, 'host');
    runner.actions.setKey('sh', { type: 'shell', content: '' });

    ['p', 'pn', 'pnpm'].forEach((partial) => bench.runAction(shellAction('host', 'sh', partial), true));
    await vi.advanceTimersByTimeAsync(400);

    expect(runner.runAction).toHaveBeenCalledTimes(1);
    expect(runner.runAction.mock.calls[0][0]).toMatchObject({ action: { content: 'pnpm' } });
  });
});

describe('views', () => {
  it('begins visible, on code, with no remembered choice', async () => {
    const { bench } = build();

    expect([bench.showWorkbench.get(), bench.currentView.get(), bench.userSelectedView.get()]).toEqual([
      true,
      'code',
      undefined,
    ]);
  });

  it('remembers a picked tab but not automatic switches; visibility can be toggled', async () => {
    const { bench } = build();

    bench.selectWorkbenchView('settings', { userInitiated: true });
    bench.selectWorkbenchView('preview');

    expect(bench.currentView.get()).toBe('preview');
    expect(bench.userSelectedView.get()).toBe('settings');

    bench.setShowWorkbench(false);
    expect(bench.showWorkbench.get()).toBe(false);
  });
});

describe('resetWorkbench', () => {
  it('puts all workbench state back to its defaults and bumps the generation', async () => {
    const { bench, files } = build();
    withArtifact(bench, 'old');
    bench.selectWorkbenchView('diff', { userInitiated: true });
    bench.showWorkbench.set(false);
    bench.unsavedFiles.set(new Set([`${world.root}/dirty.js`]));
    bench.actionAlert.set(WARNING);

    const before = bench.projectGeneration.get();
    await bench.resetWorkbench();

    expect(bench.artifacts.get()).toStrictEqual({});
    expect(bench.artifactIdList).toHaveLength(0);
    expect(bench.showWorkbench.get()).toBe(true);
    expect(bench.currentView.get()).toBe('code');
    expect(bench.userSelectedView.get()).toBeUndefined();
    expect(bench.unsavedFiles.get().size).toBe(0);
    expect(bench.actionAlert.get()).toBeUndefined();
    expect(bench.projectGeneration.get()).toBe(before + 1);
    expect(files.reset.mock.calls).toEqual([[{ clearContainer: true, skipUnusedWorkspace: true }]]);
  });

  it('does not ask to clear a runtime that never booted', async () => {
    world.booted.loaded = false;

    const { bench, files } = build();
    await bench.resetWorkbench();

    expect(files.reset).toHaveBeenCalledWith({ clearContainer: false, skipUnusedWorkspace: true });
  });

  it('aborts runners and waits for the active command to stop before clearing files', async () => {
    const { bench, files } = build();
    const runner = withArtifact(bench, 'leaving');
    bench.devrTerminal.executionState.set({ sessionId: 'sess-9', active: true });

    const stopping = gate();
    const stop = bench.devrTerminal.stop as Mock;
    stop.mockReturnValueOnce(stopping.shut);

    const pending = bench.resetWorkbench();

    expect(runner.abortAllActions).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith('sess-9');

    await Promise.resolve('tick');
    expect(files.reset).not.toHaveBeenCalled();

    stopping.open();
    await pending;
    expect(files.reset).toHaveBeenCalledTimes(1);
  });

  it('leaves an inactive command alone', async () => {
    const { bench } = build();
    bench.devrTerminal.executionState.set({ sessionId: 'quiet', active: false });

    await bench.resetWorkbench();

    expect(bench.devrTerminal.stop).not.toHaveBeenCalled();
  });

  it('is a no-op when already superseded on entry', async () => {
    const { bench, files } = build();
    const runner = withArtifact(bench, 'stays');
    const before = bench.projectGeneration.get();

    await bench.resetWorkbench(() => false);

    expect(runner.abortAllActions).not.toHaveBeenCalled();
    expect(bench.projectGeneration.get()).toBe(before);
    expect(files.reset).not.toHaveBeenCalled();
  });

  it('stops before clearing when superseded during the wait', async () => {
    const { bench, files } = build();
    withArtifact(bench, 'arriving');

    const draining = gate();
    vi.spyOn(bench, 'waitForExecutionQueue').mockReturnValueOnce(draining.shut);

    let stillCurrent = true;

    const pending = bench.resetWorkbench(() => stillCurrent);

    stillCurrent = false;
    draining.open();
    await pending;

    expect(files.reset).not.toHaveBeenCalled();
    expect(bench.artifacts.get().arriving).toBeDefined();
  });

  it('drops streamed samples that were scheduled before the reset', async () => {
    vi.useFakeTimers();

    const { bench } = build();
    const runner = withArtifact(bench, 'host');
    runner.actions.setKey('sh', { type: 'shell', content: '' });

    bench.runAction(shellAction('host', 'sh', 'echo hi'), true);

    const pending = bench.resetWorkbench();
    await vi.advanceTimersByTimeAsync(400);
    await pending;

    expect(runner.runAction).not.toHaveBeenCalled();
  });

  it('drops a final action queued before the reset', async () => {
    const { bench } = build();
    const runner = withArtifact(bench, 'host');
    known(runner, shellAction('host', 'sh', 'echo late'));

    const blocker = gate();
    void bench.addToExecutionQueue(() => blocker.shut);
    bench.runAction(shellAction('host', 'sh', 'echo late'));

    const pending = bench.resetWorkbench();
    blocker.open();
    await pending;

    expect(runner.runAction).not.toHaveBeenCalled();
  });
});
