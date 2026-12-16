import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandFor, DevrRuntime, flattenTree, fromBase64, readEvents, toBase64, toSandboxPath } from './runtime';

const sse = (events: unknown[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')),
      );
      controller.close();
    },
  });

/** A stand-in for /api/sandbox/:project: records calls, answers from a table. */
function fakeServer(answers: Record<string, (body: any) => Response | Promise<Response>>) {
  const calls: { method: string; path: string; body: any }[] = [];

  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const path = String(url).replace(/^\/api\/sandbox\/proj-1\//, '');
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });

    const answer = answers[`${method} ${path.split('?')[0]}`];

    return answer ? answer(body) : Response.json({});
  }) as unknown as typeof fetch;

  return { calls, fetchImpl };
}

describe('paths', () => {
  it('map the project folder to the sandbox and refuse anything else', () => {
    expect(toSandboxPath('/home/project')).toBe('.');
    expect(toSandboxPath('/home/project/')).toBe('.');
    expect(toSandboxPath('/home/project/src/a.ts')).toBe('src/a.ts');
    expect(toSandboxPath('src/a.ts')).toBe('src/a.ts');
    expect(toSandboxPath('./src/a.ts')).toBe('src/a.ts');
    expect(() => toSandboxPath('/etc/passwd')).toThrow(/ENOENT/);
    expect(() => toSandboxPath('/home/projectx/a')).toThrow(/ENOENT/);
  });
});

describe('commands', () => {
  it('turn spawns into sandbox commands', () => {
    expect(commandFor('/bin/jsh', ['-c', 'npm run dev'])).toEqual({ command: 'npm run dev', interactive: false });
    expect(commandFor('/bin/jsh', ['--osc'])).toMatchObject({ interactive: true });
    expect(commandFor('npm', ['run', 'build'])).toEqual({ command: 'npm run build', interactive: false });
    expect(commandFor('node', ['-e', "console.log('a b')"]).command).toBe(`node -e 'console.log('\\''a b'\\'')'`);
  });
});

describe('mount trees', () => {
  it('flatten to files and folders, binary as base64', () => {
    const files = flattenTree({
      'package.json': { file: { contents: '{}' } },
      src: { directory: { 'logo.png': { file: { contents: new Uint8Array([0, 255]) } } } },
    });

    expect(files).toEqual([
      { path: 'package.json', content: '{}', encoding: 'utf8' },
      { path: 'src', type: 'dir' },
      { path: 'src/logo.png', content: toBase64(new Uint8Array([0, 255])), encoding: 'base64' },
    ]);
    expect([...fromBase64(files[2].content!)]).toEqual([0, 255]);
  });
});

describe('DevrRuntime', () => {
  it('starts the sandbox once, then reads, writes and lists through the Studio', async () => {
    const { calls, fetchImpl } = fakeServer({
      'GET file': () => Response.json({ path: 'a.txt', encoding: 'utf8', content: 'hello', size: 5 }),
      'GET files': () =>
        Response.json({
          entries: [
            { path: 'src/a.ts', type: 'file' },
            { path: 'src/lib', type: 'dir' },
          ],
        }),
      'GET events': () => new Response(sse([])),
    });

    const runtime = new DevrRuntime(Promise.resolve('proj-1'), fetchImpl);

    expect(await runtime.fs.readFile('/home/project/a.txt', 'utf-8')).toBe('hello');
    expect(new TextDecoder().decode(await runtime.fs.readFile('a.txt'))).toBe('hello');
    await runtime.fs.writeFile('/home/project/b.bin', new Uint8Array([1, 2]));

    const entries = await runtime.fs.readdir('/home/project/src', { withFileTypes: true });
    expect(entries.map((entry) => [entry.name, entry.isDirectory()])).toEqual([
      ['a.ts', false],
      ['lib', true],
    ]);

    runtime.teardown();

    expect(calls.filter((call) => call.path === 'start')).toHaveLength(1);
    expect(calls.find((call) => call.method === 'PUT')).toMatchObject({
      path: 'file',
      body: { path: 'b.bin', encoding: 'base64', content: toBase64(new Uint8Array([1, 2])) },
    });
    expect(calls.find((call) => call.path.startsWith('files?'))!.path).toBe('files?dir=src&depth=1');
  });

  it('never starts the sandbox for someone who may only view: joins it when running, otherwise stops there', async () => {
    let status = 'stopped';

    const { calls, fetchImpl } = fakeServer({
      'GET status': () => Response.json({ status }),
      'GET files': () => Response.json({ entries: [] }),
      'GET events': () => new Response(sse([])),
    });

    const asked: string[] = [];

    const runtime = new DevrRuntime(Promise.resolve('proj-1'), fetchImpl, {
      mayStart: (project) => {
        asked.push(project);
        return false;
      },
    });

    await expect(runtime.fs.readdir('/home/project')).rejects.toMatchObject({ code: 'not_running' });
    expect(calls.map((call) => call.path)).toEqual(['status']);

    status = 'running';
    expect(await runtime.fs.readdir('/home/project')).toEqual([]);
    runtime.teardown();

    expect(asked).toEqual(['proj-1', 'proj-1']);
    expect(calls.some((call) => call.method !== 'GET')).toBe(false);
    expect(calls.some((call) => call.path.startsWith('events'))).toBe(true);
  });

  it('never starts a paused sandbox when a viewer resumes it, and joins once it is running', async () => {
    let status = 'stopped';

    const states: string[] = [];

    const { calls, fetchImpl } = fakeServer({
      'GET status': () => Response.json({ status }),
      'GET events': () => new Response(sse([])),
    });

    const runtime = new DevrRuntime(Promise.resolve('proj-1'), fetchImpl, {
      mayStart: () => false,
      onState: (state) => states.push(state.kind),
    });

    await expect(runtime.resume()).rejects.toMatchObject({ code: 'not_running' });
    expect(states.at(-1)).toBe('failed');

    status = 'running';
    await runtime.resume();
    runtime.teardown();

    expect(states).toContain('running');
    expect(calls.some((call) => call.path === 'start')).toBe(false);
  });

  it('reports a missing file the way callers expect', async () => {
    const { fetchImpl } = fakeServer({
      'GET file': () => Response.json({ error: 'a.txt does not exist.', code: 'not_found' }, { status: 404 }),
      'GET events': () => new Response(sse([])),
    });

    const runtime = new DevrRuntime(Promise.resolve('proj-1'), fetchImpl);
    const error = await runtime.fs.readFile('a.txt', 'utf-8').catch((caught) => caught);

    runtime.teardown();
    expect(error.code).toBe('ENOENT');
    expect(error.message).toContain('ENOENT');
  });

  it('runs a process: output, exit code and typed input', async () => {
    const { calls, fetchImpl } = fakeServer({
      'POST exec': () => Response.json({ id: '11111111-1111-4111-8111-111111111111', status: 'running' }),
      'GET exec/11111111-1111-4111-8111-111111111111/stream': () =>
        new Response(
          sse([
            { type: 'output', stream: 'stdout', data: 'built\n' },
            { type: 'exit', exitCode: 2, signal: null },
          ]),
        ),
      'GET events': () => new Response(sse([])),
    });

    const runtime = new DevrRuntime(Promise.resolve('proj-1'), fetchImpl);
    const process = await runtime.spawn('npm', ['run', 'build'], { env: { CI: true } });

    const writer = process.input.getWriter();
    await writer.write('y');
    await writer.write('\n');

    let output = '';
    await process.output.pipeTo(new WritableStream({ write: (chunk) => void (output += chunk) }));

    expect(output).toBe('built\n');
    expect(await process.exit).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 30));
    runtime.teardown();

    expect(calls.find((call) => call.path === 'exec')!.body).toEqual({
      command: 'npm run build',
      cwd: '.',
      env: { CI: 'true' },
    });
    expect(calls.filter((call) => call.path.endsWith('/input')).map((call) => call.body.data)).toEqual(['y\n']);
  });

  it('turns sandbox events into file changes and previews', async () => {
    const { fetchImpl } = fakeServer({
      'GET events': () =>
        new Response(
          sse([
            { type: 'hello', ports: [], processes: [] },
            {
              type: 'files',
              paths: ['src/a.ts', 'src', 'old.ts'],
              changes: [
                { path: 'src/a.ts', kind: 'file' },
                { path: 'src', kind: 'dir' },
                { path: 'old.ts', kind: 'gone' },
              ],
            },
            { type: 'port', port: 5173, open: true },
          ]),
        ),
      'GET file': () => Response.json({ encoding: 'utf8', content: 'export {}' }),
      'POST preview-link': () =>
        Response.json({
          url: 'https://p1--5173--preview.dev.devr.it/__devr/open?x=1',
          origin: 'https://p1--5173--preview.dev.devr.it',
        }),
    });

    const runtime = new DevrRuntime(Promise.resolve('proj-1'), fetchImpl);
    const changes: any[] = [];
    const ports: unknown[][] = [];

    runtime.internal.watchPaths({}, (events) => changes.push(...events));
    runtime.on('port', (...args) => ports.push(args));
    await runtime.ready();
    await new Promise((resolve) => setTimeout(resolve, 50));
    runtime.teardown();

    expect(changes.map((change) => [change.type, change.path])).toEqual([
      ['change', '/home/project/src/a.ts'],
      ['add_dir', '/home/project/src'],
      ['remove_dir', '/home/project/old.ts'],
    ]);
    expect(new TextDecoder().decode(changes[0].buffer)).toBe('export {}');
    expect(ports).toEqual([[5173, 'open', 'https://p1--5173--preview.dev.devr.it']]);
  });
});

describe('a command whose connection is cut', () => {
  const ID = '22222222-2222-4222-8222-222222222222';
  const started = () => Response.json({ id: ID, status: 'running' });

  const out = (data: string, at?: number) => ({
    type: 'output',
    stream: 'stdout',
    data,
    ...(at === undefined ? {} : { at }),
  });

  /** An event feed a test writes to; it stays open. */
  function feed() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;

    const body = new ReadableStream<Uint8Array>({ start: (given) => void (controller = given) });

    return {
      response: () => new Response(body),
      send: (event: unknown) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)),
    };
  }

  async function run(answers: Parameters<typeof fakeServer>[0]) {
    const server = fakeServer({
      'POST exec': started,
      'GET events': () => new Promise<Response>(() => undefined),
      ...answers,
    });

    const runtime = new DevrRuntime(Promise.resolve('proj-1'), server.fetchImpl);
    const process = await runtime.spawn('/bin/jsh', ['-c', 'npm install']);

    let output = '';

    const drained = process.output.pipeTo(new WritableStream({ write: (chunk) => void (output += chunk) }));

    return { ...server, runtime, process, drained, output: () => output };
  }

  it('takes the exit from the command state when the stream ends without one', async () => {
    const { runtime, process, drained, output } = await run({
      [`GET exec/${ID}/stream`]: () => new Response(sse([out('added 1 package\n')])),
      [`GET exec/${ID}`]: () => Response.json({ id: ID, status: 'exited', exitCode: 0, signal: null }),
    });

    expect(await process.exit).toBe(0);
    await drained;
    runtime.teardown();
    expect(output()).toBe('added 1 package\n');
  }, 10_000);

  it.each([
    ['positions from the sandbox', [out('one\n', 0)], [out('one\n', 0), out('two\n', 4)]],
    ['a plain replay', [out('one\n')], [out('one\ntw'), out('o\n')]],
  ])('follows a command that still runs again, without repeating output (%s)', async (_name, first, second) => {
    const streams = [first, [...second, { type: 'exit', exitCode: 3, signal: null }]];

    const { runtime, process, drained, output } = await run({
      [`GET exec/${ID}/stream`]: () => new Response(sse(streams.shift()!)),
      [`GET exec/${ID}`]: () => Response.json({ id: ID, status: 'running', exitCode: null, signal: null }),
    });

    expect(await process.exit).toBe(3);
    await drained;
    runtime.teardown();
    expect(output()).toBe('one\ntwo\n');
  });

  it('does not call a command failed because the sandbox could not be reached for a moment', async () => {
    const answers = [
      () => Promise.reject(new TypeError('network lost')),
      () => Response.json({ error: 'busy', code: 'unreachable' }, { status: 503 }),
      () => new Response(sse([out('ok\n', 0), { type: 'exit', exitCode: 0, signal: null }])),
    ];

    const { runtime, process, drained, output } = await run({
      [`GET exec/${ID}/stream`]: () => answers.shift()!(),
      [`GET exec/${ID}`]: () => Promise.reject(new TypeError('network lost')),
    });

    expect(await process.exit).toBe(0);
    await drained;
    runtime.teardown();
    expect(output()).toBe('ok\n');
  });

  it('takes the exit from the event feed while its own stream hangs', async () => {
    const events = feed();

    const { runtime, process, drained } = await run({
      'GET events': events.response,
      [`GET exec/${ID}/stream`]: () => new Promise<Response>(() => undefined),
    });

    events.send({ type: 'process', id: ID, status: 'exited', exitCode: 7, signal: null });
    expect(await process.exit).toBe(7);
    await drained;
    runtime.teardown();
  });

  it('ends a command that is gone because its sandbox was stopped', async () => {
    const { runtime, process, drained, output } = await run({
      [`GET exec/${ID}/stream`]: () => new Response(sse([])),
      [`GET exec/${ID}`]: () => Response.json({ error: 'No such command.', code: 'not_found' }, { status: 404 }),
    });

    expect(await process.exit).toBe(1);
    await drained;
    runtime.teardown();
    expect(output()).toContain('paused');
  });

  it('gives up on a connection that went quiet', async () => {
    const silent = new ReadableStream<Uint8Array>({ start: () => undefined });
    await expect(readEvents(silent, 20).next()).rejects.toThrow(/quiet/);
  });
});

describe('a sandbox that is not simply running', () => {
  const stoppedReply = () => Response.json({ error: 'The sandbox is paused.', code: 'stopped' }, { status: 409 });
  const busyReply = () => Response.json({ error: 'All in use.', code: 'at_capacity' }, { status: 503 });

  const open = (events: unknown[]) => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) =>
        events.forEach((event) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))),
    });

    return new Response(body);
  };

  const hello = (ports: number[] = []) => open([{ type: 'hello', ports, processes: [] }]);

  const link = (hours: number) => () =>
    Response.json({
      url: 'https://p.test/__devr/open',
      origin: 'https://p.test',
      expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
    });

  function start(answers: Parameters<typeof fakeServer>[0]) {
    const server = fakeServer({ 'GET events': () => hello(), ...answers });
    const states: string[] = [];
    const reloads = vi.fn();

    const runtime = new DevrRuntime(Promise.resolve('proj-1'), server.fetchImpl, {
      onState: ({ kind }) => void (states.at(-1) !== kind && states.push(kind)),
      onPreviewReload: reloads,
    });

    const count = (method: string, path: string) =>
      server.calls.filter((call) => call.method === method && call.path.split('?')[0] === path).length;

    return { ...server, runtime, states, reloads, count };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits in line for a slot, then loads the files that could not be listed', async () => {
    const replies = [busyReply, busyReply, () => Response.json({})];

    const { runtime, states } = start({
      'POST start': () => replies.shift()!(),
      'GET files': () => Response.json({ entries: [{ path: 'src', type: 'dir' }] }),
    });

    const seen: string[] = [];
    runtime.internal.watchPaths({}, (events) => seen.push(...events.map((event) => event.path)));
    await vi.advanceTimersByTimeAsync(5000);

    expect(states).toEqual(['starting', 'queued', 'running']);
    expect(seen).toEqual(['/home/project/src']);
    runtime.teardown();
  });

  it('lists the files again once a failed start works', async () => {
    let up = false;

    const { runtime, states } = start({
      'POST start': () => (up ? Response.json({}) : Response.json({ error: 'No.', code: 'internal' }, { status: 500 })),
      'GET files': () => Response.json({ entries: [{ path: 'src', type: 'dir' }] }),
    });

    const seen: string[] = [];
    runtime.internal.watchPaths({}, (events) => seen.push(...events.map((event) => event.path)));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(states.at(-1)).toBe('failed');
    expect(seen).toEqual([]);

    up = true;
    await runtime.resume();
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual(['/home/project/src']);
    runtime.teardown();
  });

  it('does not repeat a start that was refused', async () => {
    const { runtime, count } = start({
      'POST start': () => Response.json({ error: 'No access.', code: 'forbidden' }, { status: 403 }),
    });

    await expect(runtime.ready()).rejects.toThrow('No access.');
    expect(count('POST', 'start')).toBe(1);
  });

  it('shows a paused sandbox without waking it, until someone resumes or uses it', async () => {
    let paused = false;

    const { runtime, states, count } = start({
      'GET events': () =>
        paused ? stoppedReply() : new Response(sse([{ type: 'hello', ports: [5173], processes: [] }])),
      'POST preview-link': link(12),
    });

    const ports: unknown[][] = [];
    runtime.on('port', (...args) => ports.push(args.slice(0, 2)));
    await runtime.ready();
    await vi.advanceTimersByTimeAsync(100);
    expect(ports).toEqual([[5173, 'open']]);

    paused = true;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(states.at(-1)).toBe('paused');
    expect(ports.at(-1)).toEqual([5173, 'close']);
    expect(count('POST', 'start')).toBe(1);

    // A heartbeat is about looking: it leaves a paused sandbox alone.
    await runtime.heartbeat();
    expect(count('POST', 'touch')).toBe(0);

    paused = false;
    await runtime.resume();
    await vi.advanceTimersByTimeAsync(1000);
    expect(states.at(-1)).toBe('running');
    expect(ports.at(-1)).toEqual([5173, 'open']);

    paused = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(states.at(-1)).toBe('paused');
    paused = false;
    await runtime.fs.writeFile('a.txt', 'x');
    expect(states.at(-1)).toBe('running');
    runtime.teardown();
  });

  it('says someone is looking, also to a runner that does not know that call', async () => {
    const { runtime, count } = start({
      'POST touch': () => Response.json({ error: 'No such call.', code: 'not_found' }, { status: 404 }),
    });

    await runtime.ready();
    await runtime.heartbeat();
    await runtime.heartbeat();
    expect(count('POST', 'touch')).toBe(1);
    expect(count('GET', 'ports')).toBe(2);
    runtime.teardown();
  });

  it('replaces a preview link before it runs out, and reloads the page only if it already had', async () => {
    let hours = 12;

    const { runtime, reloads, count } = start({
      'GET events': () => hello([5173]),
      'POST preview-link': () => link(hours)(),
      'POST touch': () => Response.json({ status: 'running' }),
    });

    await runtime.ready();
    await vi.advanceTimersByTimeAsync(10);
    await runtime.heartbeat();
    expect(count('POST', 'preview-link')).toBe(1);

    vi.setSystemTime(Date.now() + 7 * 3_600_000);
    await runtime.heartbeat();
    expect(count('POST', 'preview-link')).toBe(2);
    expect(reloads).not.toHaveBeenCalled();

    hours = 1;
    vi.setSystemTime(Date.now() + 13 * 3_600_000);
    await runtime.heartbeat();
    expect(count('POST', 'preview-link')).toBe(3);
    expect(reloads).toHaveBeenCalledTimes(1);
    runtime.teardown();
  });
});
