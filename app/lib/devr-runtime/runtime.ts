/*
 * The Devr runtime in the browser: the project's files, commands, terminal and previews, all
 * living in the project's Devr Sandbox on our servers (see docs/sandboxes.md). It offers the
 * small runtime interface the workbench, terminal, command runner and builder tools use, so
 * they work unchanged whether a project runs here or in the in-page runtime.
 *
 * Every call goes through /api/sandbox/:project/..., which checks the member's access.
 */

export const WORKDIR = '/home/project';

export type RuntimeEvent = 'port' | 'server-ready' | 'error' | 'preview-message';

export interface WatchEvent {
  /** `update_directory` comes only from the in-browser runtime (Community edition) and changes nothing. */
  type: 'change' | 'add_file' | 'remove_file' | 'add_dir' | 'remove_dir' | 'update_directory';
  path: string;
  mtime: number;
  ino: number;
  buffer?: Uint8Array;
}

export interface DirEntry {
  name: string;
  isFile(): boolean;
  isDirectory(): boolean;
}

export interface RuntimeProcess {
  output: ReadableStream<string>;
  input: WritableStream<string>;
  exit: Promise<number>;
  kill(): void;
  resize(size: { cols: number; rows: number }): void;
}

export interface SpawnOptions {
  cwd?: string;
  env?: Record<string, string | number | boolean>;
  terminal?: { cols: number; rows: number };
  output?: boolean;
}

export type FileTree = Record<
  string,
  { file: { contents: string | Uint8Array } } | { directory: FileTree } | { file: { symlink: string } }
>;

type Listener = (...args: any[]) => void;

interface ApiErrorBody {
  error?: string;
  code?: string;
}

export class RuntimeError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'RuntimeError';
  }
}

/* ---------- helpers ---------- */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function toBase64(bytes: Uint8Array): string {
  let binary = '';

  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }

  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

/** A runtime path (absolute under the project folder, or relative to it) as a sandbox path. */
export function toSandboxPath(path: string): string {
  const clean = String(path).replace(/\/+$/, '') || '/';

  if (clean === WORKDIR || clean === '.' || clean === '') {
    return '.';
  }

  if (clean.startsWith(`${WORKDIR}/`)) {
    return clean.slice(WORKDIR.length + 1);
  }

  if (clean.startsWith('/')) {
    throw new RuntimeError(`ENOENT: no such file or directory, '${path}' is outside the project`, 'ENOENT', 404);
  }

  return clean.replace(/^\.\//, '');
}

export const toRuntimePath = (path: string) => (path === '.' ? WORKDIR : `${WORKDIR}/${path}`);

/** POSIX shell quoting for one argument. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

const TERMINAL_SHELL = 'script -qfec "bash --noprofile --rcfile /opt/devr-agent/shell.bashrc -i" /dev/null';

/** The sandbox command for a runtime spawn. */
export function commandFor(command: string, args: string[] = []): { command: string; interactive: boolean } {
  if (command === '/bin/jsh' || command === 'jsh') {
    const at = args.indexOf('-c');

    if (at !== -1) {
      return { command: args[at + 1] ?? 'true', interactive: false };
    }

    return { command: TERMINAL_SHELL, interactive: true };
  }

  return { command: [command, ...args].map(shellQuote).join(' '), interactive: false };
}

/** Flattens a mount tree into files to write. */
export function flattenTree(
  tree: FileTree,
  prefix = '',
): { path: string; type?: 'dir'; content?: string; encoding?: 'utf8' | 'base64' }[] {
  const files: { path: string; type?: 'dir'; content?: string; encoding?: 'utf8' | 'base64' }[] = [];

  for (const [name, node] of Object.entries(tree)) {
    const path = prefix ? `${prefix}/${name}` : name;

    if ('directory' in node) {
      files.push({ path, type: 'dir' });
      files.push(...flattenTree(node.directory, path));
    } else if ('contents' in node.file) {
      const { contents } = node.file;
      files.push(
        typeof contents === 'string'
          ? { path, content: contents, encoding: 'utf8' }
          : { path, content: toBase64(contents), encoding: 'base64' },
      );
    }
  }

  return files;
}

/** Server-sent events from a fetch response, one parsed `data:` block at a time. */
export async function* readEvents<T>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const reader = body.getReader();

  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();

      if (done) {
        return;
      }

      buffer += textDecoder.decode(value, { stream: true });

      let end = buffer.indexOf('\n\n');

      while (end !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);

        if (block.startsWith('data: ')) {
          yield JSON.parse(block.slice(6)) as T;
        }

        end = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/* ---------- the runtime ---------- */

export class DevrRuntime {
  readonly workdir = WORKDIR;
  readonly fs: DevrFileSystem;
  readonly internal: { watchPaths: (options: unknown, callback: (events: WatchEvent[]) => void) => () => void };

  private readonly _listeners = new Map<RuntimeEvent, Set<Listener>>();
  private readonly _watchers = new Set<(events: WatchEvent[]) => void>();
  private readonly _previews = new Map<number, string>();
  private _project: Promise<string>;
  private _started: Promise<void> | null = null;
  private _closed = false;
  private _events: AbortController | null = null;

  constructor(
    project: Promise<string>,
    private readonly _fetch: typeof fetch = (...args) => fetch(...args),
  ) {
    this._project = project;
    this.fs = new DevrFileSystem(this);
    this.internal = {
      watchPaths: (_options, callback) => {
        this._watchers.add(callback);

        // A watcher first hears about every file already in the sandbox (a project reopened).
        void this._sendExisting(callback);

        return () => this._watchers.delete(callback);
      },
    };
  }

  /** Calls the project's sandbox; starts it (once) first. */
  async call<T>(method: string, path: string, body?: unknown, { raw = false } = {}): Promise<T> {
    await this.ready();

    return this._call<T>(method, path, body, { raw });
  }

  private async _call<T>(method: string, path: string, body?: unknown, { raw = false } = {}): Promise<T> {
    const project = await this._project;

    const response = await this._fetch(`/api/sandbox/${encodeURIComponent(project)}/${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });

    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as ApiErrorBody;
      const code = response.status === 404 && detail.code === 'not_found' ? 'ENOENT' : (detail.code ?? 'sandbox_error');

      const message =
        code === 'ENOENT'
          ? `ENOENT: ${detail.error ?? 'no such file or directory'}`
          : (detail.error ?? 'The sandbox could not do that.');

      throw new RuntimeError(message, code, response.status);
    }

    return (raw ? response : await response.json()) as T;
  }

  /** Starts the sandbox and the live event feed, once. */
  ready(): Promise<void> {
    this._started ??= this._call('POST', 'start').then(() => {
      void this._followEvents();
    });

    this._started.catch(() => {
      // A failed start is retried by the next call.
      this._started = null;
    });

    return this._started;
  }

  on(event: RuntimeEvent, listener: Listener): () => void {
    const set = this._listeners.get(event) ?? new Set();
    set.add(listener);
    this._listeners.set(event, set);

    return () => set.delete(listener);
  }

  private _emit(event: RuntimeEvent, ...args: unknown[]) {
    for (const listener of this._listeners.get(event) ?? []) {
      try {
        listener(...args);
      } catch (error) {
        console.error('[runtime] listener failed', error);
      }
    }
  }

  /** Previews get their address from the runner; scripts are not injected into them. */
  async setPreviewScript(_script: string) {
    // Previews run the app as it is; nothing is injected.
  }

  async mount(tree: FileTree) {
    const files = flattenTree(tree);

    for (let at = 0; at < files.length; at += 500) {
      await this.call('PUT', 'files', { files: files.slice(at, at + 500) });
    }
  }

  async spawn(command: string, args: string[] = [], options: SpawnOptions = {}): Promise<RuntimeProcess> {
    const { command: line, interactive } = commandFor(command, args);
    const env: Record<string, string> = {};

    for (const [key, value] of Object.entries(options.env ?? {})) {
      env[key] = String(value);
    }

    if (interactive && options.terminal) {
      env.DEVR_COLS = String(options.terminal.cols);
      env.DEVR_ROWS = String(options.terminal.rows);
    }

    const cwd = options.cwd ? toSandboxPath(options.cwd) : '.';
    const started = await this.call<{ id: string }>('POST', 'exec', { command: line, cwd, env });

    return new SandboxProcess(this, started.id);
  }

  teardown() {
    this._closed = true;
    this._events?.abort();
  }

  /* ---- live events: files, ports, processes ---- */

  private async _followEvents() {
    let delay = 500;

    while (!this._closed) {
      this._events = new AbortController();

      try {
        const project = await this._project;

        const response = await this._fetch(`/api/sandbox/${encodeURIComponent(project)}/events`, {
          signal: this._events.signal,
          credentials: 'same-origin',
        });

        if (!response.ok || !response.body) {
          throw new Error(`events ${response.status}`);
        }

        delay = 500;

        for await (const event of readEvents<any>(response.body)) {
          await this._handle(event);
        }
      } catch (error) {
        if (this._closed) {
          return;
        }

        console.warn('[runtime] event feed interrupted; reconnecting', (error as Error)?.message);
      }

      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 10_000);
    }
  }

  private async _handle(event: any) {
    if (event.type === 'hello') {
      const open = new Set<number>(event.ports ?? []);

      for (const port of [...this._previews.keys()]) {
        if (!open.has(port)) {
          await this._port(port, false);
        }
      }

      for (const port of open) {
        if (!this._previews.has(port)) {
          await this._port(port, true);
        }
      }
    } else if (event.type === 'port') {
      await this._port(event.port, event.open);
    } else if (event.type === 'files' && this._watchers.size > 0) {
      const events = await this._fileEvents(event.changes ?? []);

      if (events.length) {
        for (const watcher of this._watchers) {
          watcher(events);
        }
      }
    }
  }

  private async _port(port: number, open: boolean) {
    if (!open) {
      const origin = this._previews.get(port);
      this._previews.delete(port);

      if (origin) {
        this._emit('port', port, 'close', origin);
      }

      return;
    }

    try {
      const link = await this._call<{ url: string; origin: string }>('POST', 'preview-link', { port, open: true });

      // Sets the preview's cookie without asking the app for anything.
      await this._fetch(link.url, { mode: 'no-cors', credentials: 'include' }).catch(() => undefined);

      this._previews.set(port, link.origin);
      this._emit('port', port, 'open', link.origin);
      this._emit('server-ready', port, link.origin);
    } catch (error) {
      console.warn('[runtime] preview link failed for port', port, (error as Error)?.message);
    }
  }

  private async _sendExisting(callback: (events: WatchEvent[]) => void) {
    try {
      const { entries } = await this.call<{ entries: { path: string; type: string; size?: number }[] }>(
        'GET',
        'files?dir=.',
      );
      const changes = entries
        .filter((entry) => entry.type === 'dir' || (entry.type === 'file' && (entry.size ?? 0) <= 1024 * 1024))
        .slice(0, 3000)
        .map((entry) => ({ path: entry.path, kind: entry.type === 'dir' ? ('dir' as const) : ('file' as const) }));

      for (let at = 0; at < changes.length; at += 40) {
        const events = await this._fileEvents(changes.slice(at, at + 40));

        if (events.length && this._watchers.has(callback)) {
          callback(events);
        }
      }
    } catch (error) {
      console.warn('[runtime] could not load the project files', (error as Error)?.message);
    }
  }

  private async _fileEvents(changes: { path: string; kind: 'file' | 'dir' | 'gone' }[]): Promise<WatchEvent[]> {
    const now = Date.now();

    const events = await Promise.all(
      changes
        .filter((change) => !change.path.endsWith('package-lock.json'))
        .map(async (change): Promise<WatchEvent | null> => {
          const path = toRuntimePath(change.path);

          if (change.kind === 'dir') {
            return { type: 'add_dir', path, mtime: now, ino: 0 };
          }

          if (change.kind === 'gone') {
            return { type: 'remove_dir', path, mtime: now, ino: 0 };
          }

          try {
            const file = await this._call<{ encoding: 'utf8' | 'base64'; content: string }>(
              'GET',
              `file?path=${encodeURIComponent(change.path)}`,
            );

            const buffer = file.encoding === 'base64' ? fromBase64(file.content) : textEncoder.encode(file.content);

            return { type: 'change', path, mtime: now, ino: 0, buffer };
          } catch {
            return null; // Too large to show, or gone again already.
          }
        }),
    );

    return events.filter((event): event is WatchEvent => event !== null);
  }
}

/* ---------- files ---------- */

class DevrFileSystem {
  constructor(private readonly _runtime: DevrRuntime) {}

  async readFile(path: string, encoding?: string | { encoding?: string }): Promise<any> {
    const wanted = typeof encoding === 'string' ? encoding : encoding?.encoding;

    const file = await this._runtime.call<{ encoding: 'utf8' | 'base64'; content: string }>(
      'GET',
      `file?path=${encodeURIComponent(toSandboxPath(path))}`,
    );

    if (wanted) {
      return file.encoding === 'base64' ? textDecoder.decode(fromBase64(file.content)) : file.content;
    }

    return file.encoding === 'base64' ? fromBase64(file.content) : textEncoder.encode(file.content);
  }

  async writeFile(path: string, data: string | Uint8Array, _options?: unknown) {
    await this._runtime.call('PUT', 'file', {
      path: toSandboxPath(path),
      ...(typeof data === 'string'
        ? { content: data, encoding: 'utf8' }
        : { content: toBase64(data), encoding: 'base64' }),
    });
  }

  async readdir(path: string, options?: { withFileTypes?: boolean }): Promise<any[]> {
    const dir = toSandboxPath(path);

    const { entries } = await this._runtime.call<{ entries: { path: string; type: string }[] }>(
      'GET',
      `files?dir=${encodeURIComponent(dir)}&depth=1`,
    );

    const named = entries.map((entry) => ({ name: entry.path.split('/').pop() ?? entry.path, type: entry.type }));

    if (!options?.withFileTypes) {
      return named.map((entry) => entry.name);
    }

    return named.map((entry): DirEntry => ({
      name: entry.name,
      isFile: () => entry.type === 'file',
      isDirectory: () => entry.type === 'dir',
    }));
  }

  async mkdir(path: string, _options?: { recursive?: boolean }) {
    await this._runtime.call('POST', 'mkdir', { path: toSandboxPath(path) });
  }

  async rm(path: string, _options?: { recursive?: boolean; force?: boolean }) {
    await this._runtime.call('DELETE', `file?path=${encodeURIComponent(toSandboxPath(path))}`);
  }

  async rename(from: string, to: string) {
    await this._runtime.call('POST', 'move', { from: toSandboxPath(from), to: toSandboxPath(to) });
  }
}

/* ---------- processes ---------- */

class SandboxProcess implements RuntimeProcess {
  readonly output: ReadableStream<string>;
  readonly input: WritableStream<string>;
  readonly exit: Promise<number>;

  private _pending = '';
  private _flushing: Promise<void> = Promise.resolve();
  private _timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly _runtime: DevrRuntime,
    readonly id: string,
  ) {
    let settle!: (code: number) => void;
    this.exit = new Promise((resolve) => (settle = resolve));

    const runtime = _runtime;

    this.output = new ReadableStream<string>({
      async start(controller) {
        try {
          const response = await runtime.call<Response>('GET', `exec/${id}/stream`, undefined, { raw: true });

          for await (const event of readEvents<any>(response.body!)) {
            if (event.type === 'output') {
              controller.enqueue(event.data);
            } else if (event.type === 'exit') {
              settle(event.exitCode ?? (event.signal ? 130 : 1));
              break;
            }
          }
        } catch (error) {
          controller.enqueue(`\r\n[the sandbox connection was lost: ${(error as Error)?.message ?? 'unknown'}]\r\n`);
          settle(1);
        }

        controller.close();
      },
    });

    // Keystrokes are sent in small batches, in order.
    this.input = new WritableStream<string>({
      write: (data) => {
        this._pending += data;
        this._timer ??= setTimeout(() => this._flush(), 8);
      },
    });
  }

  private _flush() {
    this._timer = null;

    const data = this._pending;
    this._pending = '';

    if (!data) {
      return;
    }

    this._flushing = this._flushing
      .then(() => this._runtime.call('POST', `exec/${this.id}/input`, { data }))
      .then(
        () => undefined,
        () => undefined,
      );
  }

  kill() {
    void this._runtime.call('POST', `exec/${this.id}/kill`).catch(() => undefined);
  }

  resize(_size: { cols: number; rows: number }) {
    // The terminal size is set when the shell starts.
  }
}
