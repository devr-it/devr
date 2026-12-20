/*
 * The project tool bridge from the outside: a genuine MCP client and server
 * talking over an in-memory link, with the runtime and the workbench swapped
 * for a tiny in-memory project (bytes on disk, the tracked tree, locks and
 * scripted processes).
 *
 * Path rules, listings, output buffering and the gate verdict have their own
 * suite (projectMcp.support.spec.ts); install gating against a serial queue is
 * covered in projectMcp.installGate.spec.ts.
 */
import * as fc from 'fast-check';
import { vi, expect, it as scenario, describe as group, beforeEach as prepare, afterEach as cleanup } from 'vitest';

type TreeEntry = { type: 'file'; content: string; isBinary: boolean } | { type: 'folder' };
type Tree = Record<string, TreeEntry>;

const world = vi.hoisted(() => {
  const ROOT = '/home/project';

  /** Bytes on the runtime's disk by project-relative path: text, or raw bytes. */
  const disk = new Map<string, string | Uint8Array>();
  const fileLocks = new Map<string, string | undefined>();
  const folderLocks = new Map<string, string | undefined>();
  const terminal: string[] = [];

  const notFound = (where: string) => Object.assign(new Error(`ENOENT: no entry ${where}`), { code: 'ENOENT' });

  const fakeRuntime = {
    workdir: ROOT,
    spawn: (...args: unknown[]) => world.spawn(...args),
    fs: {
      async readFile(where: string) {
        const stored = disk.get(where);

        if (stored === undefined) {
          throw notFound(where);
        }

        return typeof stored === 'string' ? new TextEncoder().encode(stored) : stored;
      },
    },
  };

  const world = {
    ROOT,
    disk,
    fileLocks,
    folderLocks,
    terminal,
    spawn: vi.fn(),
    save: vi.fn(),
    create: vi.fn(),
    mkdir: vi.fn(),
    removeFile: vi.fn(),
    removeFolder: vi.fn(),
    showTerminal: vi.fn(),
    ripgrep: vi.fn(),

    runtimeModule: () => ({ projectRuntime: Promise.resolve(fakeRuntime) }),

    benchModule(makeAtom: <Value>(initial: Value) => unknown) {
      const workbenchStore = {
        projectGeneration: makeAtom(70),
        previews: makeAtom<Array<{ port: number; ready: boolean; baseUrl: string }>>([]),
        files: makeAtom<Tree>({}),
        saveFileContent: world.save,
        createFile: world.create,
        createFolder: world.mkdir,
        deleteFile: world.removeFile,
        deleteFolder: world.removeFolder,
        toggleTerminal: world.showTerminal,
        isFileLocked(where: string) {
          return fileLocks.has(where) ? { locked: true, lockedBy: fileLocks.get(where) } : { locked: false };
        },
        isFolderLocked(where: string) {
          return folderLocks.has(where) ? { isLocked: true, lockedBy: folderLocks.get(where) } : { isLocked: false };
        },
        queueProjectMutation: <Result>(work: () => Promise<Result>) => work(),
        waitForExecutionQueue: () => Promise.resolve(),
        writeToDevrTerminal: (text: string) => void terminal.push(text),
      };

      return { workbenchStore };
    },
  };

  return world;
});

vi.mock('~/lib/project-runtime', () => world.runtimeModule());
vi.mock('~/lib/stores/conversation/active-chat', async () => ({
  chatId: (await import('nanostores')).atom('chat-one'),
}));
vi.mock('~/lib/stores/workspace/workbench', async () => world.benchModule((await import('nanostores')).atom));
vi.mock('~/lib/runtime/search/ripgrepClient', () => ({ searchWithRipgrep: world.ripgrep }));

const mcp = await import('./browser-tools');
const support = await import('./projectMcp.support');
const history = await import('~/lib/stores/conversation/active-chat');
const devServer = await import('~/lib/stores/preview/dev-server');
const { workbenchStore: bench } = await import('~/lib/stores/workspace/workbench');

const { ROOT } = world;
const HEX64 = /^[0-9a-f]{64}$/;
const inRoot = (relative: string) => `${ROOT}/${relative}`;

/* ------------------------------------------------------------- the project */

/** Places files on disk and in the tracked tree; `null` marks a folder. */
function plant(entries: Record<string, string | null>) {
  const tree: Tree = { ...(bench.files.get() as Tree) };

  for (const [relative, text] of Object.entries(entries)) {
    if (text === null) {
      tree[inRoot(relative)] = { type: 'folder' };
      continue;
    }

    world.disk.set(relative, text);
    tree[inRoot(relative)] = { type: 'file', content: text, isBinary: false };
  }

  bench.files.set(tree);
}

/** The file changes on disk behind the model's back (the editor, the person). */
const changeBehindTheScenes = (relative: string, text: string) => void world.disk.set(relative, text);

/** What the workbench does on save or create: disk and tree both get the text. */
async function persist(absolute: string, text: string) {
  world.disk.set(absolute.slice(ROOT.length + 1), text);
  bench.files.set({ ...(bench.files.get() as Tree), [absolute]: { type: 'file', content: text, isBinary: false } });
}

const diskText = (relative: string) => world.disk.get(relative);

/* -------------------------------------------------------- scripted processes */

interface Scripted {
  handle: { output: ReadableStream<string>; exit: Promise<number>; kill: ReturnType<typeof vi.fn> };
  finish: (code: number) => void;
}

/** A process that prints `pieces` and exits with `code`, or keeps running until finished or killed (143). */
function scripted(pieces: string | string[], code?: number): Scripted {
  const ending = Promise.withResolvers<number>();
  const chunks = typeof pieces === 'string' ? [pieces] : pieces;

  if (code !== undefined) {
    ending.resolve(code);
  }

  const printed = new ReadableStream<string>({
    start(sink) {
      chunks.forEach((chunk) => sink.enqueue(chunk));
      sink.close();
    },
  });

  return {
    handle: { output: printed, exit: ending.promise, kill: vi.fn(() => ending.resolve(143)) },
    finish: ending.resolve,
  };
}

/** The next spawns hand out these processes, in order. */
function nextSpawns(...queue: Scripted[]) {
  queue.forEach((item) => world.spawn.mockImplementationOnce(async () => item.handle));
  return queue;
}

const launchedLines = () => world.spawn.mock.calls.map((call) => (call[1] as string[])[1]);

/* ------------------------------------------------------------ calling tools */

type Bridge = Awaited<ReturnType<typeof mcp.createProjectMcpBridge>>;
type Raw = Awaited<ReturnType<Bridge['callTool']>>;

let ownBridge: Bridge | undefined;

async function bridgeNow() {
  ownBridge ??= await mcp.createProjectMcpBridge();
  return ownBridge;
}

function inspect(raw: Raw) {
  const blocks = raw.content as Array<{ text: string }>;

  return {
    raw,
    ok: raw.isError !== true,
    fields: (raw.structuredContent ?? {}) as Record<string, unknown>,
    message: blocks[0]?.text ?? '',
  };
}

const call = async (name: string, args: Record<string, unknown> = {}) =>
  inspect(await (await bridgeNow()).callTool(name, args));

const callShared = async (name: string, args: Record<string, unknown> = {}) =>
  inspect(await mcp.callProjectMcpTool(name, args));

const switchProject = () => bench.projectGeneration.set(bench.projectGeneration.get() + 1);
const previewUp = () => bench.previews.set([{ port: 5173, ready: true, baseUrl: 'https://preview.example' }]);

const ORIGINAL_WAITS = { ...mcp.COMMAND_WAIT_MS };

prepare(() => {
  vi.resetAllMocks();
  Object.assign(mcp.COMMAND_WAIT_MS, { run: 150, test: 150, install: 150, other: 150, poll: 600 });
  world.disk.clear();
  world.fileLocks.clear();
  world.folderLocks.clear();
  world.terminal.splice(0);
  world.save.mockImplementation(persist);
  world.create.mockImplementation(persist);
});

cleanup(async () => {
  await mcp.closeProjectMcpBridge();
  await ownBridge?.close();
  ownBridge = undefined;
  vi.unstubAllGlobals().useRealTimers();
  history.chatId.set('chat-one');
  switchProject();
  bench.previews.set([]);
  bench.files.set({});
  Object.assign(mcp.COMMAND_WAIT_MS, ORIGINAL_WAITS);
});

/* ==================================================================== suite */

group('restoring a saved project', () => {
  const plan = { type: 'Vite', setupCommand: 'yarn install', startCommand: 'yarn dev', followupMessage: '' };
  const pinNow = () => ({ generation: bench.projectGeneration.get(), chatId: 'chat-one' });

  scenario('starts the dev server exactly when the install exits with 0 (property)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 255 }), async (code) => {
        world.spawn.mockReset();
        nextSpawns(scripted('installed\n', code), scripted('serving\n', 0));

        try {
          const restoring = mcp.startRestoredProject(plan, pinNow());

          if (code === 0) {
            await expect(restoring).resolves.toBeUndefined();
            expect(launchedLines()).toStrictEqual(['yarn install', 'yarn dev']);
          } else {
            await expect(restoring).rejects.toThrow(`Command exited with code ${code}.`);
            expect(launchedLines()).toStrictEqual(['yarn install']);
          }
        } finally {
          await mcp.closeProjectMcpBridge();
        }
      }),
      { examples: [[0], [1], [127]], numRuns: 16 },
    );
  });

  scenario('launches through the project shell with -c', async () => {
    nextSpawns(scripted('serving\n', 0));

    await mcp.startRestoredProject({ ...plan, setupCommand: undefined }, pinNow());

    expect(world.spawn.mock.calls).toStrictEqual([['/bin/jsh', ['-c', 'yarn dev'], { purpose: 'run' }]]);
  });

  scenario.each([0, 6])('waits for a slow install before any start (install exits %i)', async (code) => {
    const install = scripted('installing\n');
    const installLaunched = Promise.withResolvers<void>();
    world.spawn.mockImplementationOnce(async () => {
      installLaunched.resolve();
      return install.handle;
    });
    nextSpawns(scripted('serving\n', 0));

    const outcome = mcp.startRestoredProject(plan, pinNow()).then(
      () => 'ok',
      (failure: Error) => failure.message,
    );

    await installLaunched.promise;
    expect(launchedLines()).toStrictEqual(['yarn install']);
    install.finish(code);

    expect(await outcome).toBe(code === 0 ? 'ok' : `Command exited with code ${code}.`);
    expect(launchedLines()).toStrictEqual(code === 0 ? ['yarn install', 'yarn dev'] : ['yarn install']);
  });

  scenario('keeps polling an install that is still going after the first answer', async () => {
    mcp.COMMAND_WAIT_MS.install = 15;

    const install = scripted('installing\n');
    nextSpawns(install, scripted('serving\n', 0));
    setTimeout(() => install.finish(0), 100);

    await mcp.startRestoredProject(plan, pinNow());

    expect(launchedLines()).toStrictEqual(['yarn install', 'yarn dev']);
  });

  scenario('runs only the setup step when there is no start command', async () => {
    nextSpawns(scripted('installed\n', 0));

    await mcp.startRestoredProject({ ...plan, startCommand: undefined }, pinNow());

    expect(launchedLines()).toStrictEqual(['yarn install']);
  });

  scenario('does nothing at all when neither command is given', async () => {
    await mcp.startRestoredProject({ ...plan, setupCommand: undefined, startCommand: undefined }, pinNow());

    expect(world.spawn).not.toHaveBeenCalled();
  });

  scenario('refuses an outdated project generation without spawning', async () => {
    const stale = { generation: bench.projectGeneration.get() - 1, chatId: 'chat-one' };

    await expect(mcp.startRestoredProject(plan, stale)).rejects.toThrow(/Another project was opened/);
    expect(world.spawn).not.toHaveBeenCalled();
  });

  scenario('refuses a pin for a different chat without spawning', async () => {
    const elsewhere = { generation: bench.projectGeneration.get(), chatId: 'chat-two' };

    await expect(mcp.startRestoredProject(plan, elsewhere)).rejects.toThrow(/Another chat was opened/);
    expect(world.spawn).not.toHaveBeenCalled();
  });
});

group('workspace_run_command', () => {
  scenario('answers a finished command in full and mirrors it to the terminal log without opening it', async () => {
    nextSpawns(scripted(['good ', 'morning\n'], 0));

    const answer = await call('workspace_run_command', { command: 'printf greeting' });
    const quietExit = { outputStream: 'combined', truncated: false, previewReady: false };

    expect(world.spawn).toHaveBeenCalledWith('/bin/jsh', ['-c', 'printf greeting']);
    expect(answer.ok).toBe(true);
    expect(answer.fields).toStrictEqual({
      processId: expect.stringMatching(/^p-[0-9a-f]{8}$/),
      command: 'printf greeting',
      purpose: 'other',
      output: 'good morning\n',
      status: 'exited',
      exitCode: 0,
      ...quietExit,
    });
    expect(world.terminal.slice(0, 3)).toStrictEqual(['\r\n$ printf greeting\r\n', 'good ', 'morning\n']);
    expect(world.showTerminal).not.toHaveBeenCalled();
  });

  scenario('writes the exit code to the log after the command ends', async () => {
    nextSpawns(scripted('', 9));

    await call('workspace_run_command', { command: 'false-ish' });

    await vi.waitFor(() => expect(world.terminal).toContain('\r\n[Command exited with code 9]\r\n'));
  });

  scenario('flags a non-zero exit as an error on launch and on a later poll', async () => {
    nextSpawns(scripted('no "serve" script\n', 1));

    const launch = await call('workspace_run_command', { command: 'yarn serve' });
    const poll = await call('workspace_get_process_output', { processId: launch.fields.processId });

    for (const answer of [launch, poll]) {
      expect(answer.ok).toBe(false);
      expect(answer.fields).toMatchObject({
        status: 'exited',
        exitCode: 1,
        isError: true,
        error: expect.stringMatching(/^Command exited with code 1\.$/),
        output: 'no "serve" script\n',
      });
    }
  });

  scenario('names a missing executable on exit 127 and points at the install', async () => {
    nextSpawns(scripted('jsh: command not found: vitest\n', 127));

    const answer = await call('workspace_run_command', { command: 'yarn test', purpose: 'test' });

    expect(answer.ok).toBe(false);
    expect(answer.fields.error).toBe(
      'Command not found: vitest (exit code 127). When a package of this project provides it, complete the install, then run yarn test.',
    );
  });

  scenario('falls back to the plain exit message on 127 when no command name is printed', async () => {
    nextSpawns(scripted('something odd\n', 127));

    const answer = await call('workspace_run_command', { command: 'mystery' });

    expect(answer.fields.error).toBe('Command exited with code 127.');
  });

  scenario('treats a rejected exit promise as exit code -1', async () => {
    const lost = scripted('partial');
    lost.handle.exit = Promise.reject(new Error('connection dropped'));
    nextSpawns(lost);

    const answer = await call('workspace_run_command', { command: 'unstable' });

    expect(answer.fields).toMatchObject({ status: 'exited', exitCode: -1, error: 'Command exited with code -1.' });
  });

  scenario('turns a plain-object spawn failure into readable text and logs it', async () => {
    world.spawn.mockRejectedValueOnce({ code: 'ENOENT', message: 'shell binary missing' });

    const answer = await call('workspace_run_command', { command: 'yarn ci' });

    expect(answer.ok).toBe(false);
    expect(answer.raw.content).toStrictEqual([{ type: 'text', text: 'shell binary missing' }]);
    expect(world.terminal.some((line) => line.includes('Command failed: shell binary missing'))).toBe(true);
  });

  scenario('keeps going when the output stream breaks, noting the error in the output', async () => {
    const torn = new ReadableStream<string>({
      start(sink) {
        sink.enqueue('half a line\n');
        sink.error(new Error('stream torn'));
      },
    });
    world.spawn.mockResolvedValueOnce({ output: torn, exit: Promise.resolve(0), kill: vi.fn() });

    const answer = await call('workspace_run_command', { command: 'chatty' });

    expect(answer.ok).toBe(true);
    expect(answer.fields.output).toMatch(/\[output stream error: Error: stream torn\]/);
  });

  scenario('answers "running" at the cap, leaves the process alone, and reports its exit on a poll', async () => {
    const [server] = nextSpawns(scripted('watching for changes\n'));

    const launch = await call('workspace_run_command', { command: 'yarn watch' });

    expect(launch.fields).toMatchObject({ status: 'running', output: 'watching for changes\n' });
    expect(launch.fields.exitCode).toBeUndefined();
    expect(server.handle.kill).not.toHaveBeenCalled();

    server.finish(3);

    const poll = await call('workspace_get_process_output', { processId: launch.fields.processId });
    expect(poll.ok).toBe(false);
    expect(poll.fields).toMatchObject({ status: 'exited', exitCode: 3 });
  });

  scenario('reports previewReady for a dev server that keeps running', async () => {
    const [server] = nextSpawns(scripted('ready in 300ms\n'));
    previewUp();

    const answer = await call('workspace_run_command', { command: 'yarn dev' });

    expect(answer.fields).toMatchObject({ status: 'running', previewReady: true });
    expect(server.handle.kill).not.toHaveBeenCalled();
  });

  scenario('repeats the command and purpose in every answer about it', async () => {
    nextSpawns(scripted('Found 0 errors\n', 0));

    const launch = await call('workspace_run_command', { command: 'yarn tsc -b', purpose: 'test' });
    const poll = await call('workspace_get_process_output', { processId: launch.fields.processId });

    for (const answer of [launch, poll]) {
      expect(answer.fields).toMatchObject({ command: 'yarn tsc -b', purpose: 'test', exitCode: 0 });
    }
  });

  scenario('keeps only the newest 32,000 characters of output, marked as truncated', async () => {
    nextSpawns(scripted(['x'.repeat(18_000), 'y'.repeat(18_000), 'END'], 0));

    const { fields } = await call('workspace_run_command', { command: 'noisy' });
    const output = String(fields.output);

    expect(fields.truncated).toBe(true);
    expect(output.length).toBe(32_000);
    expect(output.startsWith(support.OUTPUT_TRUNCATION_MARKER)).toBe(true);
    expect(output.endsWith('yyyyyEND')).toBe(true);
  });

  scenario.each([
    ['the same text', 'yarn dev'],
    ['a cd into the root first', `cd ${ROOT} && yarn dev`],
    ['a quoted cd into the root', `cd '${ROOT}' && yarn dev`],
  ])('reuses a running dev server when asked again with %s', async (_label, again) => {
    nextSpawns(scripted('ready\n'));

    const first = await call('workspace_run_command', { command: 'yarn dev', purpose: 'run' });
    const second = await call('workspace_run_command', { command: again, purpose: 'run' });

    expect(world.spawn).toHaveBeenCalledTimes(1);
    expect(second.fields).toMatchObject({ processId: first.fields.processId, reused: true, status: 'running' });
    expect('reused' in first.fields).toBe(false);
  });

  scenario('launches a fresh dev server once the earlier one has exited', async () => {
    nextSpawns(scripted('boom\n', 1), scripted('ready\n'));

    const first = await call('workspace_run_command', { command: 'yarn dev', purpose: 'run' });
    const second = await call('workspace_run_command', { command: 'yarn dev', purpose: 'run' });

    expect(world.spawn).toHaveBeenCalledTimes(2);
    expect(second.fields.processId).not.toBe(first.fields.processId);
  });

  scenario('never reuses a dev server for a command with another purpose', async () => {
    nextSpawns(scripted('ready\n'), scripted('ok\n', 0));

    await call('workspace_run_command', { command: 'yarn dev', purpose: 'run' });

    const check = await call('workspace_run_command', { command: 'yarn dev', purpose: 'test' });

    expect(world.spawn).toHaveBeenCalledTimes(2);
    expect('reused' in check.fields).toBe(false);
  });

  scenario('announces a started dev server and install to the preview', async () => {
    nextSpawns(scripted('ready\n'), scripted('fetching\n'));

    const server = await call('workspace_run_command', { command: 'vite --host', purpose: 'run' });
    const install = await call('workspace_run_command', { command: 'yarn', purpose: 'install' });

    expect(devServer.devProcesses.get().run).toMatchObject({
      processId: server.fields.processId,
      command: 'vite --host',
      purpose: 'run',
    });
    expect(devServer.devProcesses.get().install).toMatchObject({ processId: install.fields.processId });
  });

  scenario('keeps ordinary commands out of the preview announcements', async () => {
    nextSpawns(scripted('a b c\n', 0));

    await call('workspace_run_command', { command: 'ls', purpose: 'other' });

    expect(devServer.devProcesses.get().run).toBeUndefined();
    expect(devServer.devProcesses.get().install).toBeUndefined();
  });

  group('when it answers', () => {
    scenario('answers a check the moment it exits, well before its cap', async () => {
      expect(ORIGINAL_WAITS.test).toBeGreaterThanOrEqual(60_000);
      mcp.COMMAND_WAIT_MS.test = 6_000;

      const check = scripted('running suites\n');
      nextSpawns(check);
      setTimeout(() => check.finish(0), 120);

      const began = performance.now();
      const answer = await call('workspace_run_command', { command: 'yarn vitest', purpose: 'test' });

      expect(answer.fields).toMatchObject({ status: 'exited', exitCode: 0 });
      expect(performance.now() - began).toBeLessThan(4_000);
    });

    scenario('answers a dev server start as soon as a preview is being served', async () => {
      mcp.COMMAND_WAIT_MS.run = 6_000;
      nextSpawns(scripted('booting\n'));
      setTimeout(previewUp, 120);

      const began = performance.now();
      const answer = await call('workspace_run_command', { command: 'yarn dev', purpose: 'run' });

      expect(answer.fields).toMatchObject({ status: 'running', previewReady: true });
      expect(performance.now() - began).toBeLessThan(4_000);
    });
  });

  group('how many it tracks', () => {
    prepare(() => {
      mcp.COMMAND_WAIT_MS.other = 0;
    });

    scenario('drops finished commands to make room for new ones', async () => {
      world.spawn.mockImplementation(async () => scripted('fin\n', 0).handle);

      const handed: unknown[] = [];

      for (let index = 0; index <= 50; index += 1) {
        handed.push((await call('workspace_run_command', { command: `echo item-${index}` })).fields.processId);
      }

      expect(new Set(handed).size).toBe(51);
      expect((await call('workspace_get_process_output', { processId: handed[0] })).message).toMatch(/Unknown process/);
      expect((await call('workspace_get_process_output', { processId: handed[50] })).ok).toBe(true);
    });

    scenario('refuses another command while fifty are still running', async () => {
      world.spawn.mockImplementation(async () => scripted('busy\n').handle);

      for (let index = 0; index < 50; index += 1) {
        await call('workspace_run_command', { command: `sleep ${index + 100}` });
      }

      const refused = await call('workspace_run_command', { command: 'one too many' });

      expect(refused.ok).toBe(false);
      expect(refused.message).toBe('The limit of running project processes is reached. Stop one first.');
      expect(world.spawn).toHaveBeenCalledTimes(50);
    });
  });
});

group('polling and stopping processes', () => {
  scenario.each(['workspace_get_process_output', 'workspace_stop_process'])(
    '%s refuses an id it never issued',
    async (name) => {
      const answer = await call(name, { processId: 'p-deadbeef' });

      expect(answer.ok).toBe(false);
      expect(answer.message).toBe(
        'Unknown process: p-deadbeef. Copy the exact processId from the workspace_run_command result.',
      );
    },
  );

  scenario('stops a running process and describes what it stopped', async () => {
    const [server] = nextSpawns(scripted('ready\n'));
    const launch = await call('workspace_run_command', { command: 'yarn dev', purpose: 'run' });

    const stop = await call('workspace_stop_process', { processId: launch.fields.processId });

    expect(server.handle.kill).toHaveBeenCalledTimes(1);
    expect(stop.fields).toStrictEqual({
      processId: launch.fields.processId,
      stopped: true,
      command: 'yarn dev',
      purpose: 'run',
    });
  });

  scenario('does not kill a process that has already exited', async () => {
    const [finished] = nextSpawns(scripted('done\n', 0));
    const launch = await call('workspace_run_command', { command: 'true' });

    const stop = await call('workspace_stop_process', { processId: launch.fields.processId });

    expect(stop.fields.stopped).toBe(true);
    expect(finished.handle.kill).not.toHaveBeenCalled();
  });

  scenario('answers a poll of a running dev server right away once the preview is up', async () => {
    nextSpawns(scripted(['compiling\n', 'compiled\n']));

    const launch = await call('workspace_run_command', { command: 'yarn dev', purpose: 'run' });
    previewUp();

    const poll = await call('workspace_get_process_output', { processId: launch.fields.processId });

    expect(poll.fields).toMatchObject({ status: 'running', previewReady: true, output: 'compiling\ncompiled\n' });
  });
});

group('bridge lifetime', () => {
  scenario('kills running commands on close and refuses every call afterwards', async () => {
    const [server] = nextSpawns(scripted('ready\n'));
    const bridge = await bridgeNow();
    await bridge.callTool('workspace_run_command', { command: 'yarn dev', purpose: 'run' });

    await bridge.close();
    ownBridge = undefined;

    expect(server.handle.kill).toHaveBeenCalledTimes(1);
    await expect(bridge.callTool('workspace_list_paths', {})).rejects.toThrow('Project MCP bridge is closed.');
  });

  scenario('kills running commands and goes quiet once another project opens', async () => {
    const [server] = nextSpawns(scripted('ready\n'));
    const bridge = await bridgeNow();
    await bridge.callTool('workspace_run_command', { command: 'yarn dev', purpose: 'run' });

    switchProject();

    expect(server.handle.kill).toHaveBeenCalledTimes(1);
    await expect(bridge.callTool('workspace_list_paths', {})).rejects.toThrow(
      'Another project was opened while this tool was working.',
    );
  });

  scenario('goes quiet once a different chat is opened', async () => {
    const bridge = await bridgeNow();
    history.chatId.set('chat-two');

    await expect(bridge.callTool('workspace_list_paths', {})).rejects.toThrow(/Another project was opened/);
  });

  scenario('still records how an install ended after the chat moved on', async () => {
    const install = scripted('added 1 package\n');
    nextSpawns(install);

    const bridge = await mcp.createProjectMcpBridge();
    const running = bridge.callTool('workspace_run_command', { command: 'npm install', purpose: 'install' });
    running.catch(() => undefined);
    await vi.waitFor(() => expect(devServer.devProcesses.get().install).toBeDefined());

    history.chatId.set('chat-two');
    install.finish(0);
    await vi.waitFor(() => expect(devServer.devProcesses.get().install?.exitCode).toBe(0));

    await running.catch(() => undefined);
    await bridge.close();
  });

  scenario('kills a process that was spawned just as the project changed', async () => {
    const straggler = scripted('late output\n');
    world.spawn.mockImplementationOnce(async () => {
      switchProject();
      return straggler.handle;
    });

    const bridge = await bridgeNow();

    await expect(bridge.callTool('workspace_run_command', { command: 'yarn dev' })).rejects.toThrow(
      /Another project was opened/,
    );
    expect(straggler.handle.kill).toHaveBeenCalled();
  });

  scenario.each(['shell_exec', 'project_eval'])('refuses %s, which is not a project tool', async (name) => {
    const bridge = await bridgeNow();

    await expect(bridge.callTool(name, {})).rejects.toThrow(`Unknown project tool: ${name}`);
  });

  scenario('refuses a call pinned to another generation', async () => {
    const bridge = await bridgeNow();

    await expect(bridge.callTool('workspace_list_paths', {}, { generation: bridge.generation() + 3 })).rejects.toThrow(
      'Another project was opened, so this tool did not run.',
    );
  });

  scenario('refuses a call pinned to another chat', async () => {
    const bridge = await bridgeNow();

    await expect(bridge.callTool('workspace_list_paths', {}, { chatId: 'chat-nine' })).rejects.toThrow(
      'Another chat was opened, so this tool did not run.',
    );
  });

  scenario('reports the generation it was opened for', async () => {
    const opened = bench.projectGeneration.get();
    const bridge = await bridgeNow();

    expect(bridge.generation()).toBe(opened);
  });

  scenario('rejects arguments outside the schema without reading anything', async () => {
    plant({ 'z.txt': 'zed' });

    const answer = await call('workspace_read_file', { path: 'z.txt', charset: 'utf-16' });

    expect(answer.ok).toBe(false);
    expect('content' in answer.fields).toBe(false);
  });
});

group('the shared bridge', () => {
  scenario('replaces its bridge when only the active chat changes', async () => {
    await callShared('workspace_list_paths');
    history.chatId.set('chat-two');
    expect((await callShared('workspace_list_paths')).ok).toBe(true);
  });
  scenario('refuses a call for an outdated generation', async () => {
    const pin = { generation: bench.projectGeneration.get() + 4 };

    await expect(mcp.callProjectMcpTool('workspace_list_paths', {}, pin)).rejects.toThrow(/Another project was opened/);
  });

  scenario('refuses a call for another chat', async () => {
    await expect(mcp.callProjectMcpTool('workspace_list_paths', {}, { chatId: 'chat-x' })).rejects.toThrow(
      /Another chat was opened/,
    );
  });

  scenario('is one bridge for calls made together, so a read guards a later patch', async () => {
    plant({ 'todo.md': 'one\ntwo\n' });

    const together = [callShared('workspace_read_file', { path: 'todo.md' }), callShared('workspace_list_paths')];
    const [read] = await Promise.all(together);
    expect(read.fields.content).toBe('one\ntwo\n');

    changeBehindTheScenes('todo.md', 'one\ntwo\nthree\n');

    const patch = await callShared('workspace_patch_file', { path: 'todo.md', oldText: 'two', newText: 'TWO' });
    expect(patch.ok).toBe(false);
    expect(patch.message).toMatch(/Patch conflict/);
  });

  scenario('applies a patch after a shared read when nothing moved', async () => {
    plant({ 'todo.md': 'one\ntwo\n' });
    await callShared('workspace_read_file', { path: 'todo.md' });

    const patch = await callShared('workspace_patch_file', { path: 'todo.md', oldText: 'two', newText: 'TWO' });

    expect(patch.fields).toMatchObject({ patched: true, changed: true });
    expect(diskText('todo.md')).toBe('one\nTWO\n');
  });

  scenario('is replaced by a fresh bridge, without the old processes, after a project change', async () => {
    const [server] = nextSpawns(scripted('ready\n'));
    const launch = await callShared('workspace_run_command', { command: 'yarn dev', purpose: 'run' });

    switchProject();

    const poll = await callShared('workspace_get_process_output', { processId: launch.fields.processId });
    expect(server.handle.kill).toHaveBeenCalled();
    expect(poll.message).toMatch(/Unknown process/);
  });

  scenario('closing it stops its commands, and the next call opens a new one', async () => {
    const [server] = nextSpawns(scripted('ready\n'));
    const launch = await callShared('workspace_run_command', { command: 'yarn dev', purpose: 'run' });

    await mcp.closeProjectMcpBridge();
    expect(server.handle.kill).toHaveBeenCalledTimes(1);

    const poll = await callShared('workspace_get_process_output', { processId: launch.fields.processId });
    expect(poll.message).toMatch(/Unknown process/);
  });

  scenario('closing when nothing is open is harmless', async () => {
    await expect(mcp.closeProjectMcpBridge()).resolves.toBeUndefined();
  });
});

group('discovery', () => {
  const twoFiles = [
    { path: 'index.html', type: 'file' },
    { path: 'lib/start.ts', type: 'file' },
  ];

  scenario.each([
    ['no path', {}],
    ['an empty path', { path: '' }],
    ['a dot', { path: '.' }],
    ['a dot slash', { path: './' }],
    ['the absolute root', { path: ROOT }],
    ['the absolute root with a slash', { path: `${ROOT}/` }],
  ])('lists the whole project for %s', async (_label, args) => {
    plant({ 'index.html': '<!doctype html>', 'lib/start.ts': 'export {};' });

    const listing = await call('workspace_list_paths', args);

    expect(listing.fields).toStrictEqual({ entries: twoFiles, truncated: false });
  });

  scenario('scopes a listing to a folder named by its absolute path', async () => {
    plant({ 'index.html': '', lib: null, 'lib/start.ts': '' });

    const listing = await call('workspace_list_paths', { path: inRoot('lib') });

    expect(listing.fields.entries).toStrictEqual([
      { path: 'lib', type: 'folder' },
      { path: 'lib/start.ts', type: 'file' },
    ]);
  });

  scenario('matches a folder scope by whole path segments only', async () => {
    plant({ 'lib/a.ts': '', 'library/b.ts': '' });

    const listing = await call('workspace_list_paths', { path: 'lib' });

    expect(listing.fields.entries).toStrictEqual([{ path: 'lib/a.ts', type: 'file' }]);
  });

  scenario('stops at the limit and says the listing was cut', async () => {
    plant({ 'a.ts': '', 'b.ts': '', 'c.ts': '' });

    const listing = await call('workspace_list_paths', { limit: 2 });

    expect(listing.fields).toStrictEqual({
      entries: [
        { path: 'a.ts', type: 'file' },
        { path: 'b.ts', type: 'file' },
      ],
      truncated: true,
    });
  });

  scenario('never lists dependency trees and sends a dependency listing to the manifest', async () => {
    plant({
      'package.json': '{}',
      node_modules: null,
      'node_modules/lodash/index.js': '',
      'packages/site/node_modules/preact/index.js': '',
    });

    expect((await call('workspace_list_paths')).fields.entries).toStrictEqual([{ path: 'package.json', type: 'file' }]);

    const deps = await call('workspace_list_paths', { path: 'packages/site/node_modules' });
    expect(deps.fields).toMatchObject({ entries: [], truncated: false, note: expect.stringMatching(/package\.json/) });
  });

  scenario.each(['../sibling', `${ROOT}/../etc`, `${ROOT}-copy/file.ts`, '/var/log/app.log'])(
    'refuses %s as outside the project',
    async (outside) => {
      const answer = await call('workspace_list_paths', { path: outside });

      expect(answer.ok).toBe(false);
      expect(answer.message).toMatch(/stay inside the project/);
    },
  );

  scenario('searches with ripgrep in the resolved folder over the tracked files', async () => {
    plant({ 'lib/a.ts': 'const marker = 1;' });

    const hits = { matches: [{ path: 'lib/a.ts', line: 1, text: 'const marker = 1;' }] };
    world.ripgrep.mockResolvedValue(hits);

    const found = await call('workspace_search_content', { query: 'marker', path: inRoot('lib'), limit: 4 });

    expect(found.fields).toStrictEqual(hits);
    expect(world.ripgrep.mock.calls[0][0]).toStrictEqual({
      query: 'marker',
      path: 'lib',
      limit: 4,
      files: bench.files.get(),
      projectRoot: ROOT,
    });
    expect(world.ripgrep.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
  });

  scenario('searches the whole project for up to fifty matches by default', async () => {
    world.ripgrep.mockResolvedValue({ matches: [] });

    await call('workspace_search_content', { query: 'anything' });

    expect(world.ripgrep.mock.calls[0][0]).toMatchObject({ path: '.', limit: 50 });
  });

  scenario('turns a failed search into a tool error', async () => {
    world.ripgrep.mockRejectedValue(new Error('engine failed to load'));

    const answer = await call('workspace_search_content', { query: 'anything' });

    expect(answer).toMatchObject({ ok: false, message: 'engine failed to load' });
  });

  scenario('ranks related files: shared stem and folder, then stem, then folder, never dependencies', async () => {
    plant({
      'ui/Button.tsx': '',
      'ui/Card.tsx': '',
      'ui/button.css': '',
      'tests/button.ts': '',
      'docs/Button.stories.tsx': '',
      'node_modules/button.js': '',
    });

    const related = await call('workspace_find_related_files', { path: 'ui/Button.tsx' });

    expect(related.fields).toStrictEqual({
      source: 'ui/Button.tsx',
      related: [
        { path: 'ui/button.css', reasons: ['same directory', 'same filename stem'] },
        { path: 'tests/button.ts', reasons: ['same filename stem'] },
        { path: 'ui/Card.tsx', reasons: ['same directory'] },
      ],
      truncated: false,
    });
  });

  scenario.each(['ui/Absent.tsx', 'ui'])(
    'refuses related files for %s, which is not a tracked file',
    async (source) => {
      plant({ ui: null });

      const answer = await call('workspace_find_related_files', { path: source });

      expect(answer.message).toBe(`File does not exist: ${source}`);
    },
  );
});

group('workspace_read_file', () => {
  scenario.each(['lib/start.ts', inRoot('lib/start.ts')])(
    'reads %s with its relative path and revision',
    async (asked) => {
      plant({ 'lib/start.ts': 'console.info("go");\n' });

      const read = await call('workspace_read_file', { path: asked });

      expect(read.fields).toStrictEqual({
        path: 'lib/start.ts',
        revision: expect.stringMatching(HEX64),
        content: 'console.info("go");\n',
        truncated: false,
      });
    },
  );

  scenario('keeps the revision for unchanged content and changes it after an edit', async () => {
    plant({ 'v.txt': 'first' });

    const one = await call('workspace_read_file', { path: 'v.txt' });
    const two = await call('workspace_read_file', { path: 'v.txt' });
    changeBehindTheScenes('v.txt', 'second');

    const three = await call('workspace_read_file', { path: 'v.txt' });

    expect(two.fields.revision).toBe(one.fields.revision);
    expect(three.fields.revision).not.toBe(one.fields.revision);
  });

  scenario('numbers lines and counts them on request, whatever the line endings', async () => {
    plant({ 'steps.md': 'alpha\r\nbeta\ngamma' });

    const read = await call('workspace_read_file', { path: 'steps.md', numbered: true });

    expect(read.fields).toMatchObject({ lineCount: 3, content: '1: alpha\n2: beta\n3: gamma' });
  });

  scenario('reports a file that is not there', async () => {
    const answer = await call('workspace_read_file', { path: 'missing/here.ts' });

    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/ENOENT/);
  });

  scenario.each(['node_modules/.package-lock.json', 'apps/api/node_modules/.package-lock.json'])(
    'sends a read of npm install metadata (%s) to the root lockfile',
    async (metadata) => {
      const answer = await call('workspace_read_file', { path: metadata });

      expect(answer.ok).toBe(false);
      expect(answer.message).toMatch(/root package-lock\.json/);
    },
  );

  scenario('refuses a file over 256,000 bytes', async () => {
    world.disk.set('dump.log', 'q'.repeat(256_001));

    const answer = await call('workspace_read_file', { path: 'dump.log' });

    expect(answer.message).toBe('File exceeds the 256000-byte text limit.');
  });

  scenario('refuses bytes that do not decode as UTF-8', async () => {
    world.disk.set('photo.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0x00]));

    const answer = await call('workspace_read_file', { path: 'photo.jpg' });

    expect(answer.ok).toBe(false);
    expect('content' in answer.fields).toBe(false);
  });
});

group('workspace_write_file', () => {
  scenario('creates a new file and reports its revision and generation', async () => {
    const answer = await call('workspace_write_file', { path: 'lib/math.ts', content: 'export const three = 3;\n' });

    expect(answer.fields).toStrictEqual({
      path: 'lib/math.ts',
      written: true,
      created: true,
      changed: true,
      revision: expect.stringMatching(HEX64),
      generation: bench.projectGeneration.get(),
    });
    expect(world.create.mock.calls).toStrictEqual([[inRoot('lib/math.ts'), 'export const three = 3;\n']]);
    expect(world.save).not.toHaveBeenCalled();
  });

  scenario('writes to the same file when given an absolute project path', async () => {
    const answer = await call('workspace_write_file', { path: inRoot('lib/abs.ts'), content: 'export {};\n' });

    expect(answer.fields.path).toBe('lib/abs.ts');
    expect(diskText('lib/abs.ts')).toBe('export {};\n');
  });

  scenario('hands back the same revision that a read of the written file gives', async () => {
    const written = await call('workspace_write_file', { path: 'NOTES.md', content: '# Notes\n' });
    const read = await call('workspace_read_file', { path: 'NOTES.md' });

    expect(written.fields.revision).toBe(read.fields.revision);
  });

  scenario.each([
    ['without a flag', {}],
    ['with overwrite true', { overwrite: true }],
  ])('replaces an existing file %s', async (_label, flags) => {
    plant({ 'lib/math.ts': 'export const one = 1;\n' });

    const answer = await call('workspace_write_file', {
      path: 'lib/math.ts',
      content: 'export const n = 7;\n',
      ...flags,
    });

    expect(answer.fields).toMatchObject({ written: true, created: false, changed: true });
    expect(world.save.mock.calls).toStrictEqual([[inRoot('lib/math.ts'), 'export const n = 7;\n']]);
  });

  scenario('refuses an existing path when overwrite is false', async () => {
    plant({ 'lib/math.ts': 'export {};\n' });

    const answer = await call('workspace_write_file', { path: 'lib/math.ts', content: 'y', overwrite: false });

    expect(answer.message).toBe('There is already a file here. Pass overwrite: true if it should be replaced.');
    expect(world.save).not.toHaveBeenCalled();
  });

  scenario('reports an identical write as unchanged and saves nothing', async () => {
    plant({ 'CHANGELOG.md': 'v1\n' });

    const answer = await call('workspace_write_file', { path: 'CHANGELOG.md', content: 'v1\n' });

    expect(answer.fields).toMatchObject({ written: true, created: false, changed: false });
    expect(world.save).not.toHaveBeenCalled();
  });

  scenario('accepts a whole-file replacement that states its reason', async () => {
    plant({ 'lib/Home.tsx': 'export default function Home() { return null; }\n' });

    const answer = await call('workspace_write_file', {
      path: 'lib/Home.tsx',
      content: 'export default function Home() { return <h2>Welcome</h2>; }\n',
      replacementReason: 'The landing page was redesigned.',
    });

    expect(answer.fields).toMatchObject({ changed: true });
  });

  scenario('refuses to write over a folder', async () => {
    plant({ media: null });

    const answer = await call('workspace_write_file', { path: 'media', content: 'z' });

    expect(answer.message).toBe('The target path is a directory.');
  });

  scenario('refuses to replace an untracked file that exists on disk', async () => {
    world.disk.set('build-output.txt', 'from a script');

    const answer = await call('workspace_write_file', { path: 'build-output.txt', content: 'mine now' });

    expect(answer.message).toBe('The project has this file, but the workbench has not loaded it.');
    expect(world.create).not.toHaveBeenCalled();
  });

  scenario('counts the size limit in bytes, not characters', async () => {
    const wide = 'ü'.repeat(128_001);

    const answer = await call('workspace_write_file', { path: 'wide.txt', content: wide });

    expect(wide.length).toBeLessThan(256_000);
    expect(answer.message).toBe('Content exceeds the text file size limit.');
  });

  scenario('refuses a broken replacement and leaves the old file in place', async () => {
    const original = 'export const fine = true;\n';
    plant({ 'lib/fine.ts': original });

    const answer = await call('workspace_write_file', { path: 'lib/fine.ts', content: 'export const = ;' });

    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/Syntax check failed for lib\/fine\.ts/);
    expect(answer.message).toMatch(/File was not saved/);
    expect('retryCreatePath' in answer.fields).toBe(false);
    expect(diskText('lib/fine.ts')).toBe(original);
  });

  scenario('refuses a broken new file and names the path to retry', async () => {
    const answer = await call('workspace_write_file', {
      path: 'lib/Panel.tsx',
      content: 'export const Panel = () => <aside>',
    });

    expect(answer.ok).toBe(false);
    expect(answer.fields).toStrictEqual({
      retryCreatePath: 'lib/Panel.tsx',
      error: expect.stringMatching(/File was not saved/),
    });
    expect(world.create).not.toHaveBeenCalled();
  });

  scenario('explains source that arrived squeezed onto a single line', async () => {
    const answer = await call('workspace_write_file', {
      path: 'lib/flat.tsx',
      content: "import { useMemo } from 'react' export function Flat() { return null; }",
    });

    expect(answer.message).toMatch(/came as one line/);
  });

  scenario('repairs an early-closed JSX map in a new file and says it did', async () => {
    const source =
      "export const Menu = () => (\n  <ul>\n    {['Docs', 'Blog'] as const}.map((item) => <li key={item}>{item}</li>)}\n  </ul>\n);\n";

    const answer = await call('workspace_write_file', { path: 'lib/Menu.tsx', content: source });

    expect(answer.fields).toMatchObject({ created: true, sourceRepair: expect.stringMatching(/\.map\(\)/) });
    expect(world.create.mock.calls).toStrictEqual([
      [inRoot('lib/Menu.tsx'), source.replace("{['Docs', 'Blog'] as const}", "{(['Docs', 'Blog'] as const)")],
    ]);
  });

  scenario('skips the syntax check for files that are not source code', async () => {
    const answer = await call('workspace_write_file', { path: 'draft.md', content: 'export const = ;' });

    expect(answer.ok).toBe(true);
  });
});

group('patching and replacing lines', () => {
  const TARGET = 'lib/config.ts';
  const ORIGINAL = 'export const config = {\nmode: light\n};\n';

  prepare(() => {
    plant({ [TARGET]: ORIGINAL });
  });

  const switchMode = (extra: Record<string, unknown> = {}) =>
    call('workspace_patch_file', { path: TARGET, oldText: 'mode: light', newText: 'mode: dark', ...extra });

  const numberedRead = async () => (await call('workspace_read_file', { path: TARGET, numbered: true })).fields;

  scenario('applies a unique text match with no read beforehand', async () => {
    const answer = await switchMode();

    expect(answer.fields).toStrictEqual({
      path: TARGET,
      patched: true,
      changed: true,
      revision: expect.stringMatching(HEX64),
      generation: bench.projectGeneration.get(),
    });
    expect(world.save.mock.calls).toStrictEqual([[inRoot(TARGET), 'export const config = {\nmode: dark\n};\n']]);
  });

  scenario('returns the revision of the patched text', async () => {
    const answer = await switchMode();
    const read = await call('workspace_read_file', { path: TARGET });

    expect(answer.fields.revision).toBe(read.fields.revision);
  });

  scenario('reports a patch that changes nothing as unchanged and saves nothing', async () => {
    const answer = await call('workspace_patch_file', { path: TARGET, oldText: 'mode: light', newText: 'mode: light' });

    expect(answer.fields).toMatchObject({ patched: true, changed: false });
    expect(world.save).not.toHaveBeenCalled();
  });

  scenario('accepts a patch guarded by the exact whole content', async () => {
    expect((await switchMode({ expectedContent: ORIGINAL })).fields).toMatchObject({ patched: true, changed: true });
  });

  scenario('refuses a patch guarded by content that is out of date', async () => {
    const answer = await switchMode({ expectedContent: 'not the file' });

    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/Patch conflict: expectedContent is not what the file holds now/);
  });

  scenario('accepts an explicit revision taken from a read', async () => {
    const { revision } = (await call('workspace_read_file', { path: TARGET })).fields;

    expect((await switchMode({ expectedRevision: revision })).ok).toBe(true);
  });

  scenario('refuses an explicit revision after the file moved on, and the remembered one as well', async () => {
    const { revision } = (await call('workspace_read_file', { path: TARGET })).fields;
    changeBehindTheScenes(TARGET, `${ORIGINAL}// touched by hand\n`);

    const explicit = await switchMode({ expectedRevision: revision });
    expect(explicit.message).toMatch(/read the file and pass its new revision/);

    const remembered = await switchMode();
    expect(remembered.ok).toBe(false);
    expect(world.save).not.toHaveBeenCalled();
  });

  scenario('lets a patch follow directly on from a write', async () => {
    await call('workspace_write_file', { path: TARGET, content: 'export const width = 10;\n' });

    const answer = await call('workspace_patch_file', { path: TARGET, oldText: 'width = 10', newText: 'width = 20' });

    expect(answer.fields).toMatchObject({ patched: true, changed: true });
    expect(diskText(TARGET)).toBe('export const width = 20;\n');
  });

  scenario('lets patches chain on each returned revision', async () => {
    const first = await switchMode();

    const second = await call('workspace_patch_file', {
      path: TARGET,
      expectedRevision: first.fields.revision,
      oldText: 'mode: dark',
      newText: 'mode: auto',
    });

    expect(second.ok).toBe(true);
    expect(diskText(TARGET)).toMatch(/mode: auto/);
  });

  scenario('applies a read-guarded patch unless the file changed after the read (property)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9]{0,12}$/), fc.boolean(), async (value, touched) => {
        const text = `top\nsetting: ${value}\nbottom\n`;
        const bridge = await mcp.createProjectMcpBridge();
        world.save.mockClear();
        plant({ 'settings.txt': text });

        try {
          await bridge.callTool('workspace_read_file', { path: 'settings.txt' });

          if (touched) {
            changeBehindTheScenes('settings.txt', `extra\n${text}`);
          }

          const answer = inspect(
            await bridge.callTool('workspace_patch_file', {
              path: 'settings.txt',
              oldText: `setting: ${value}`,
              newText: `setting: ${value}2`,
            }),
          );

          if (touched) {
            expect(answer.ok).toBe(false);
            expect(world.save).not.toHaveBeenCalled();
          } else {
            expect(answer.fields.changed).toBe(true);
            expect(world.save.mock.calls).toStrictEqual([
              [inRoot('settings.txt'), `top\nsetting: ${value}2\nbottom\n`],
            ]);
          }
        } finally {
          await bridge.close();
        }
      }),
      { numRuns: 16 },
    );
  });

  scenario('sends a missed match to a numbered read and a line replacement, which then works', async () => {
    const missed = await call('workspace_patch_file', {
      path: TARGET,
      oldText: '  mode: light',
      newText: '  mode: dark',
    });
    expect(missed.ok).toBe(false);
    expect(missed.message).toMatch(/by line number with workspace_replace_lines/);

    const numbered = await numberedRead();
    expect(numbered).toMatchObject({ lineCount: 3, content: '1: export const config = {\n2: mode: light\n3: };' });

    const replaced = await call('workspace_replace_lines', {
      path: TARGET,
      startLine: 2,
      endLine: 2,
      expectedRevision: numbered.revision,
      newText: '  mode: dark,\n  level: 3,',
    });

    expect(replaced.fields).toMatchObject({ patched: true, changed: true });
    expect(diskText(TARGET)).toBe('export const config = {\n  mode: dark,\n  level: 3,\n};\n');
  });

  scenario('removes the lines when the replacement is empty', async () => {
    const { revision: seen } = await numberedRead();

    await call('workspace_replace_lines', {
      path: TARGET,
      startLine: 2,
      endLine: 2,
      expectedRevision: seen,
      newText: '',
    });

    expect(diskText(TARGET)).toBe('export const config = {\n};\n');
  });

  scenario('still supports the older lineRange form of a numbered patch', async () => {
    const { revision: seen } = await numberedRead();

    const answer = await call('workspace_patch_file', {
      path: TARGET,
      expectedRevision: seen,
      lineRange: { end: 1, start: 1 },
      newText: 'const config = {',
    });

    expect(answer.ok).toBe(true);
    expect(diskText(TARGET)).toBe('const config = {\nmode: light\n};\n');
  });

  scenario('refuses a line range that comes without a revision', async () => {
    const answer = await call('workspace_patch_file', { path: TARGET, lineRange: { start: 2, end: 2 }, newText: 'x' });

    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/Copy the revision/);
  });

  scenario('refuses a line range past the end of the file', async () => {
    const { revision: seen } = await numberedRead();

    const answer = await call('workspace_patch_file', {
      path: TARGET,
      lineRange: { start: 2, end: 8 },
      expectedRevision: seen,
      newText: 'x',
    });

    expect(answer.message).toMatch(/lines 2 to 8 are outside the file, which ends at line 3/);
  });

  scenario('refuses line edits made against a revision the file has left behind', async () => {
    const { revision: seen } = await numberedRead();
    changeBehindTheScenes(TARGET, `// shifted\n${ORIGINAL}`);

    const ranged = await call('workspace_patch_file', {
      path: TARGET,
      lineRange: { start: 2, end: 2 },
      expectedRevision: seen,
      newText: 'mode: dark',
    });
    expect(ranged.message).toMatch(/not what the file holds now/);

    const replaced = await call('workspace_replace_lines', {
      path: TARGET,
      startLine: 2,
      endLine: 2,
      expectedRevision: seen,
      newText: 'mode: dark',
    });
    expect(replaced.ok).toBe(false);
    expect(world.save).not.toHaveBeenCalled();
  });

  scenario('refuses a match that occurs more than once', async () => {
    plant({ 'twice.txt': 'v = 1\nv = 1\n' });

    const answer = await call('workspace_patch_file', { path: 'twice.txt', oldText: 'v = 1', newText: 'v = 2' });

    expect(answer.message).toMatch(/ambiguous/);
    expect(world.save).not.toHaveBeenCalled();
  });

  scenario('treats matches that differ only by line endings as the same match', async () => {
    plant({ 'mixed.txt': 'up\ndown\n..\nup\r\ndown' });

    const answer = await call('workspace_patch_file', { path: 'mixed.txt', oldText: 'up\ndown', newText: 'level' });

    expect(answer.message).toMatch(/ambiguous/);
  });

  scenario('keeps CRLF line endings when the patch itself uses LF', async () => {
    plant({ 'win.ini': 'first\r\ntheme: dark\r\nlast\r\n' });

    const answer = await call('workspace_patch_file', {
      path: 'win.ini',
      oldText: '\ntheme: dark\n',
      newText: '\ntheme: light\n',
    });

    expect(answer.fields).toMatchObject({ changed: true });
    expect(diskText('win.ini')).toBe('first\r\ntheme: light\r\nlast\r\n');
  });

  scenario('refuses a patch that would leave the source unparsable', async () => {
    const answer = await switchMode({ newText: 'mode: <' });

    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/File was not saved/);
    expect(diskText(TARGET)).toBe(ORIGINAL);
    expect((bench.files.get() as Tree)[inRoot(TARGET)]).toMatchObject({ content: ORIGINAL });
  });

  scenario.each([
    ['workspace_patch_file', { oldText: 'p', newText: 'q' }],
    ['workspace_replace_lines', { startLine: 1, endLine: 1, expectedRevision: 'c'.repeat(64), newText: 'q' }],
  ])('%s on a missing file points the model at a full write', async (name, args) => {
    const answer = await call(name, { path: 'lib/Nowhere.tsx', ...args });

    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/Write it in full with workspace_write_file/);
  });

  scenario('refuses a patch whose result goes over the size limit', async () => {
    plant({ 'grow.txt': 'tiny' });

    const answer = await call('workspace_patch_file', {
      path: 'grow.txt',
      oldText: 'tiny',
      newText: 'w'.repeat(256_001),
    });

    expect(answer.message).toBe('Patched file exceeds the text file size limit.');
  });
});

group('folders and deletion', () => {
  scenario('creates a folder through the workbench, trimming a trailing slash', async () => {
    const answer = await call('workspace_create_directory', { path: 'lib/hooks/' });

    expect(answer.fields).toStrictEqual({
      path: 'lib/hooks',
      created: true,
      generation: bench.projectGeneration.get(),
    });
    expect(world.mkdir.mock.calls).toStrictEqual([[inRoot('lib/hooks')]]);
  });

  scenario.each(['node_modules', 'apps/web/node_modules/pkg'])(
    'leaves creating %s to the package manager',
    async (where) => {
      const answer = await call('workspace_create_directory', { path: where });

      expect(answer.message).toMatch(/come from the package manager/);
      expect(world.mkdir).not.toHaveBeenCalled();
    },
  );

  scenario('deletes a file', async () => {
    plant({ 'obsolete.ts': '' });

    const answer = await call('workspace_delete_path', { path: 'obsolete.ts' });

    expect(answer.fields).toMatchObject({ path: 'obsolete.ts', deleted: true });
    expect(world.removeFile.mock.calls).toStrictEqual([[inRoot('obsolete.ts')]]);
  });

  scenario('deletes a folder only when recursive is set', async () => {
    plant({ old: null, 'old/x.ts': '' });

    expect((await call('workspace_delete_path', { path: 'old' })).message).toBe(
      'Deleting a directory requires recursive: true.',
    );
    expect(world.removeFolder).not.toHaveBeenCalled();

    const answer = await call('workspace_delete_path', { path: 'old', recursive: true });

    expect(answer.fields).toMatchObject({ path: 'old', deleted: true });
    expect(world.removeFolder.mock.calls).toStrictEqual([[inRoot('old')]]);
  });

  scenario('refuses to delete a path that does not exist', async () => {
    expect((await call('workspace_delete_path', { path: 'ghost.ts' })).message).toBe('Path does not exist: ghost.ts');
  });

  scenario.each(['.', ROOT, `${ROOT}/`])('never deletes the project root given as %s', async (rootPath) => {
    const answer = await call('workspace_delete_path', { path: rootPath, recursive: true });

    expect(answer.ok).toBe(false);
    expect(world.removeFolder).not.toHaveBeenCalled();
  });
});

group('locked paths', () => {
  prepare(() => {
    plant({ lib: null, 'lib/App.tsx': 'export {};\n', 'lib/inner': null, 'lib/inner/b.ts': 'export {};\n' });
  });

  scenario('refuses to write a locked file and names who holds the lock', async () => {
    world.fileLocks.set(inRoot('lib/App.tsx'), 'Riya');

    const answer = await call('workspace_write_file', { path: 'lib/App.tsx', content: 'export const v = 2;\n' });

    expect(answer.message).toBe(`The path is locked by Riya: ${inRoot('lib/App.tsx')}`);
    expect(world.save).not.toHaveBeenCalled();
  });

  scenario('refuses to patch a file anywhere below a locked folder', async () => {
    world.folderLocks.set(inRoot('lib'), undefined);

    const answer = await call('workspace_patch_file', { path: 'lib/inner/b.ts', oldText: 'export', newText: 'export' });

    expect(answer.message).toBe(`The path is locked: ${inRoot('lib')}`);
  });

  scenario('honours a lock on the project root itself', async () => {
    world.folderLocks.set(ROOT, 'owner');

    const answer = await call('workspace_write_file', { path: 'brand-new.ts', content: 'export {};\n' });

    expect(answer.message).toBe(`The path is locked by owner: ${ROOT}`);
  });

  scenario('refuses to create a folder that is locked or sits inside a locked one', async () => {
    world.folderLocks.set(inRoot('lib/inner'), undefined);

    expect((await call('workspace_create_directory', { path: 'lib/inner' })).ok).toBe(false);
    expect((await call('workspace_create_directory', { path: 'lib/inner/deeper' })).ok).toBe(false);
    expect(world.mkdir).not.toHaveBeenCalled();
  });

  scenario('refuses to delete a folder that contains a locked file', async () => {
    world.fileLocks.set(inRoot('lib/inner/b.ts'), undefined);

    const answer = await call('workspace_delete_path', { path: 'lib', recursive: true });

    expect(answer.message).toBe(`The path is locked: ${inRoot('lib/inner/b.ts')}`);
    expect(world.removeFolder).not.toHaveBeenCalled();
  });

  scenario('refuses to delete a locked file', async () => {
    world.fileLocks.set(inRoot('lib/App.tsx'), 'Riya');

    const answer = await call('workspace_delete_path', { path: 'lib/App.tsx' });

    expect(answer.ok).toBe(false);
    expect(world.removeFile).not.toHaveBeenCalled();
  });
});

group('web tools', () => {
  function fakeApi(...replies: Response[]) {
    const fetcher = vi.fn();
    replies.forEach((reply) => fetcher.mockResolvedValueOnce(reply));
    vi.stubGlobal('fetch', fetcher);

    return fetcher;
  }

  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const sentBody = (fetcher: ReturnType<typeof vi.fn>) =>
    JSON.parse((fetcher.mock.calls[0][1] as RequestInit).body as string);

  scenario('posts a search to the web API and returns its data', async () => {
    const fetcher = fakeApi(reply({ success: true, data: { results: [{ url: 'https://guide.example' }] } }));

    const answer = await call('research_search', { query: 'vitest mocks', limit: 3 });
    const [endpoint, init] = fetcher.mock.calls[0] as [string, RequestInit];

    expect(answer.fields).toStrictEqual({ results: [{ url: 'https://guide.example' }] });
    expect(endpoint).toBe('/api/web-search');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(sentBody(fetcher)).toStrictEqual({ operation: 'search', query: 'vitest mocks', limit: 3 });
  });

  scenario('asks for five results when no limit is given', async () => {
    const fetcher = fakeApi(reply({ success: true, data: {} }));

    await call('research_search', { query: 'zod' });

    expect(sentBody(fetcher)).toStrictEqual({ operation: 'search', query: 'zod', limit: 5 });
  });

  scenario('fetches a page by its URL', async () => {
    const fetcher = fakeApi(reply({ success: true, data: { markdown: '# Title' } }));

    const answer = await call('research_fetch', { url: 'https://guide.example/intro' });

    expect(answer.fields).toStrictEqual({ markdown: '# Title' });
    expect(sentBody(fetcher)).toStrictEqual({ url: 'https://guide.example/intro' });
  });

  scenario('reports the API error, or the HTTP status when the body cannot be read', async () => {
    fakeApi(reply({ success: false, error: 'Blocked domain.' }, 403), new Response('<p>down</p>', { status: 502 }));

    expect((await call('research_fetch', { url: 'https://b.example' })).message).toBe('Blocked domain.');
    expect((await call('research_fetch', { url: 'https://b.example' })).message).toBe('Web fetch failed (502).');
  });

  scenario('treats a 200 answer without success as a failure', async () => {
    fakeApi(reply({ data: { results: [] } }));

    expect((await call('research_search', { query: 'zod' })).message).toBe('Web search failed (200).');
  });

  scenario('names the search in the failure when the body is not JSON', async () => {
    fakeApi(new Response('gateway', { status: 504 }));

    const answer = await call('research_search', { query: 'zod' });

    expect(answer).toMatchObject({ ok: false, message: 'Web search failed (504).' });
  });
});

scenario('isolates runtime, terminal, and chat lifetime for each injected workspace', async () => {
  const { atom } = await import('nanostores');
  const chat = atom<string | undefined>('independent');
  const terminal = vi.fn();
  const { projectRuntime } = await import('~/lib/project-runtime');
  const runtime = await projectRuntime;
  const readFile = vi.fn(async () => new TextEncoder().encode('independent text'));

  const generation = atom(1);

  const other = await mcp.createProjectMcpBridge({
    workspace: new Proxy(bench, {
      get(target, key) {
        if (key === 'projectGeneration') {
          return generation;
        }

        if (key === 'writeToDevrTerminal') {
          return terminal;
        }

        return Reflect.get(target, key);
      },
    }),
    chat,
    runtime: async () =>
      new Proxy(runtime, {
        get(target, key) {
          return key === 'fs' ? { ...runtime.fs, readFile } : Reflect.get(target, key);
        },
      }),
  });

  try {
    world.disk.set('shared.txt', 'original');

    const read = () => other.callTool('workspace_read_file', { path: 'shared.txt' });
    const original = await call('workspace_read_file', { path: 'shared.txt' });
    const independent = inspect(await read());
    expect(independent.fields.content).toBe('independent text');
    expect(original.fields.content).toBe('original');
    expect(independent.fields.revision).not.toEqual(original.fields.revision);

    switchProject();
    expect(inspect(await read()).ok).toBe(true);
    nextSpawns(scripted('separate output', 0));
    await other.callTool('workspace_run_command', { command: 'echo separate', purpose: 'test' });
    expect(terminal).toHaveBeenCalledWith('separate output');
    expect(world.terminal.join('')).not.toContain('separate output');
    chat.set('elsewhere');
    chat.set('independent');
    await expect(read()).rejects.toThrow(/another project was opened/i);
  } finally {
    await other.close();
  }
});
