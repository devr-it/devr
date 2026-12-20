/*
 * Dependency-install gating for project commands, exercised through a real
 * bridge whose workbench runs every mutation on one serial chain. A dev
 * server or a check that arrives mid-install waits outside that chain, so the
 * file tools keep flowing, and is ordered against them again once it starts.
 */
import { vi, expect, it as scenario, describe as group, beforeEach as prepare, afterEach as cleanup } from 'vitest';

const rig = vi.hoisted(() => {
  let chain: Promise<unknown> = Promise.resolve();

  return {
    timeline: [] as string[],
    spawn: vi.fn(),
    read: vi.fn(),
    create: vi.fn(),

    /** The single serial queue every project mutation goes through. */
    serial<Result>(work: () => Promise<Result>): Promise<Result> {
      const next = chain.then(work);
      chain = next.catch(() => undefined);

      return next;
    },
    settled: () => chain.then(() => undefined),
    search: vi.fn(),

    runtimeModule() {
      const runtime = { workdir: '/home/project', spawn: this.spawn, fs: { readFile: this.read } };
      return { projectRuntime: Promise.resolve(runtime) };
    },

    benchModule(makeAtom: <Value>(initial: Value) => unknown) {
      const open = { locked: false, isLocked: false };

      const workbenchStore = {
        projectGeneration: makeAtom(40),
        previews: makeAtom([]),
        files: makeAtom({}),
        createFile: this.create,
        isFileLocked: () => open,
        isFolderLocked: () => open,
        queueProjectMutation: this.serial,
        waitForExecutionQueue: this.settled,
        writeToDevrTerminal: () => undefined,
      };

      return { workbenchStore };
    },
  };
});

vi.mock('~/lib/project-runtime', () => rig.runtimeModule());
vi.mock('~/lib/stores/conversation/active-chat', async () => ({
  chatId: (await import('nanostores')).atom('gate-chat'),
}));
vi.mock('~/lib/stores/workspace/workbench', async () => rig.benchModule((await import('nanostores')).atom));
vi.mock('~/lib/runtime/search/ripgrepClient', () => ({ searchWithRipgrep: rig.search }));

const bridgeModule = await import('./browser-tools');
const { workbenchStore: bench } = await import('~/lib/stores/workspace/workbench');

type Bridge = Awaited<ReturnType<typeof bridgeModule.createProjectMcpBridge>>;
type Answer = Awaited<ReturnType<Bridge['callTool']>>;

const DEFAULT_WAITS = { ...bridgeModule.COMMAND_WAIT_MS };
const fieldsOf = (answer: Answer) => (answer.structuredContent ?? {}) as Record<string, unknown>;
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const absent = () => Object.assign(new Error('ENOENT: not here'), { code: 'ENOENT' });

interface Controlled {
  end: (code: number) => void;
}

/**
 * Makes `spawn` launch a controllable process per command line. A process
 * ends only through `end` or, when `obeysKill`, through kill (code 143).
 */
function scriptProcesses(obeysKill: Record<string, boolean> = {}) {
  const launched = new Map<string, Controlled>();

  rig.spawn.mockImplementation(async (_shell: string, argv: string[]) => {
    const line = argv[1];
    const finished = Promise.withResolvers<number>();
    rig.timeline.push(`spawned(${line})`);
    launched.set(line, { end: finished.resolve });

    const printed = new ReadableStream<string>({
      start(sink) {
        sink.enqueue(`[${line}]\n`);
        sink.close();
      },
    });
    const kill = () => {
      if (obeysKill[line] !== false) {
        finished.resolve(143);
      }
    };

    return { exit: finished.promise, kill, output: printed };
  });

  return launched;
}

let active: Bridge | undefined;

async function openBridge() {
  active = await bridgeModule.createProjectMcpBridge();
  return active;
}

const run = (bridge: Bridge, command: string, purpose: string) =>
  bridge.callTool('workspace_run_command', { command, purpose });

/** Starts an install that stays running and returns its process id. */
async function beginInstall(bridge: Bridge, command = 'pnpm install') {
  const answer = fieldsOf(await run(bridge, command, 'install'));
  expect(answer.status).toBe('running');

  return String(answer.processId);
}

prepare(() => {
  vi.resetAllMocks();
  rig.timeline.splice(0);
  Object.assign(bridgeModule.COMMAND_WAIT_MS, { run: 40, test: 40, install: 40, other: 40, poll: 40 });
  rig.read.mockImplementation(async () => Promise.reject(absent()));
  rig.create.mockImplementation(async (where: string) => {
    rig.timeline.push(`created(${where})`);
    return true;
  });
});

cleanup(async () => {
  await active?.close();
  active = undefined;
  Object.assign(bridgeModule.COMMAND_WAIT_MS, DEFAULT_WAITS);
  bench.projectGeneration.set(bench.projectGeneration.get() + 1);
});

group('waiting on a dependency install', () => {
  scenario('keeps file writes moving while a dev server waits, then starts the server', async () => {
    const launched = scriptProcesses();
    const bridge = await openBridge();
    await beginInstall(bridge);

    const server = run(bridge, 'pnpm dev', 'run');
    await flush();

    const write = await bridge.callTool('workspace_write_file', { path: 'lib/fresh.ts', content: 'export {};\n' });

    expect(write.isError).toBeUndefined();
    expect(fieldsOf(write)).toMatchObject({ path: 'lib/fresh.ts', created: true });
    expect(rig.timeline).toStrictEqual(['spawned(pnpm install)', 'created(/home/project/lib/fresh.ts)']);

    launched.get('pnpm install')!.end(0);

    expect(fieldsOf(await server)).toMatchObject({ command: 'pnpm dev', purpose: 'run' });
    expect(rig.timeline.at(-1)).toBe('spawned(pnpm dev)');
    expect(rig.timeline).toHaveLength(3);
  });

  scenario('lets reads through while a check waits, and fails the check if the install fails', async () => {
    const launched = scriptProcesses();
    const bridge = await openBridge();
    const installId = await beginInstall(bridge);

    const check = run(bridge, 'pnpm typecheck', 'test');
    await flush();

    rig.read.mockResolvedValue(new TextEncoder().encode('docs\n'));

    const read = await bridge.callTool('workspace_read_file', { path: 'NOTES.md' });
    expect(fieldsOf(read)).toMatchObject({ path: 'NOTES.md', content: 'docs\n' });
    expect(rig.spawn).toHaveBeenCalledTimes(1);

    launched.get('pnpm install')!.end(2);

    const verdict = await check;
    expect(verdict.isError).toBe(true);
    expect(fieldsOf(verdict)).toMatchObject({
      command: 'pnpm typecheck',
      installProcessId: installId,
      error: expect.stringMatching(/install before it failed/),
    });
    expect(rig.spawn).toHaveBeenCalledTimes(1);
  });

  scenario('orders a write behind a dev server start that had nothing to wait for', async () => {
    scriptProcesses();

    const bridge = await openBridge();

    await Promise.all([
      run(bridge, 'pnpm dev', 'run'),
      bridge.callTool('workspace_write_file', { path: 'lib/later.ts', content: 'export {};\n' }),
    ]);

    expect(rig.timeline).toStrictEqual(['spawned(pnpm dev)', 'created(/home/project/lib/later.ts)']);
  });

  scenario('starts a single dev server for two starts parked on the same install', async () => {
    const launched = scriptProcesses();
    const bridge = await openBridge();
    await beginInstall(bridge);

    const pair = Promise.all([run(bridge, 'pnpm dev', 'run'), run(bridge, 'pnpm dev', 'run')]);
    await flush();
    launched.get('pnpm install')!.end(0);

    const [one, two] = (await pair).map(fieldsOf);

    expect(rig.spawn).toHaveBeenCalledTimes(2);
    expect(two).toMatchObject({ reused: true, processId: one.processId });
  });

  scenario('abandons the wait when the project changes, even if the install ignores kill', async () => {
    scriptProcesses({ 'pnpm install': false });

    const bridge = await openBridge();
    await beginInstall(bridge);

    const server = run(bridge, 'pnpm dev', 'run');
    await flush();
    bench.projectGeneration.set(bench.projectGeneration.get() + 1);

    await expect(server).rejects.toThrow(/Another project was opened/);
    expect(rig.spawn).toHaveBeenCalledTimes(1);
  });

  scenario('does not hold back an ordinary command during an install', async () => {
    const launched = scriptProcesses();
    const bridge = await openBridge();
    await beginInstall(bridge);

    const other = run(bridge, 'ls -a', 'other');
    await flush();

    expect(rig.timeline).toStrictEqual(['spawned(pnpm install)', 'spawned(ls -a)']);
    launched.get('ls -a')!.end(0);
    expect(fieldsOf(await other)).toMatchObject({ status: 'exited', exitCode: 0 });
  });

  scenario('ignores an install that had already failed before the dev server was asked for', async () => {
    const launched = scriptProcesses();
    const bridge = await openBridge();
    const installId = await beginInstall(bridge);

    launched.get('pnpm install')!.end(1);
    await bridge.callTool('workspace_get_process_output', { processId: installId });

    const server = fieldsOf(await run(bridge, 'pnpm dev', 'run'));

    expect(server).toMatchObject({ command: 'pnpm dev', status: 'running' });
    expect(rig.timeline).toStrictEqual(['spawned(pnpm install)', 'spawned(pnpm dev)']);
  });
});
