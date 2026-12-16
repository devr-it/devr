import { describe, expect, it } from 'vitest';
import { commandFor, DevrRuntime, flattenTree, fromBase64, toBase64, toSandboxPath } from './runtime';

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
