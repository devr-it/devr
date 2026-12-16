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

  /** `run`: the app's dev server, which the sandbox starts again by itself after a pause. */
  purpose?: 'run';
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

/** How the project's sandbox is doing, for the preview to explain. */
export type SandboxState =
  | { kind: 'starting' }
  | { kind: 'running' }
  | { kind: 'paused' }
  | { kind: 'queued'; message: string }
  | { kind: 'failed'; message: string; refused: boolean };

export interface RuntimeHooks {
  /** False for someone who may only view the project: they join a running sandbox and never start one. */
  mayStart?: (project: string) => boolean;

  onState?: (state: SandboxState) => void;

  /** The page in the preview frame must be loaded again (its link had expired, or its server is back). */
  onPreviewReload?: () => void;
}

/** Wait between attempts to start, and how often a start that only fails is tried. */
const START_RETRY_MS = { first: 1000, most: 12_000 };
const START_ATTEMPTS = 4;

/** How long callers wait in line for a slot before they are told it did not work. */
const QUEUE_WAIT_MS = 10 * 60_000;

/** How seldom, at most, a paused sandbox is looked at (someone else may have resumed it). */
const PAUSED_CHECK_MS = 30_000;

/** Preview links last 12 hours; one with less than this left is replaced. */
const LINK_LEFT_MS = 6 * 60 * 60_000;

/** Another attempt may work: the network, the runner or the sandbox was not there for a moment. */
const mayPass = (error: unknown) => !(error instanceof RuntimeError) || error.status >= 500;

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

/** The sandbox pings every open stream each 15 seconds; this long without a byte means the connection is dead. */
const STREAM_SILENCE_MS = 50_000;

/** `reader.read()`, or an error when nothing arrives for `silenceMs` (a laptop that slept, a dropped network). */
async function readWithin(reader: ReadableStreamDefaultReader<Uint8Array>, silenceMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const silent = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('the connection went quiet')), silenceMs);
  });

  try {
    return await Promise.race([reader.read(), silent]);
  } finally {
    clearTimeout(timer);
  }
}

/** Server-sent events from a fetch response, one parsed `data:` block at a time. */
export async function* readEvents<T>(
  body: ReadableStream<Uint8Array>,
  silenceMs = STREAM_SILENCE_MS,
): AsyncGenerator<T> {
  const reader = body.getReader();

  // One decoder per stream: a character split over two chunks must not leak into another stream.
  const decoder = new TextDecoder();

  let buffer = '';

  try {
    while (true) {
      const { value, done } = await readWithin(reader, silenceMs);

      if (done) {
        return;
      }

      buffer += decoder.decode(value, { stream: true });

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
    // Stops the request too, when the reader leaves before the end.
    void reader.cancel().catch(() => undefined);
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
  private readonly _processes = new Map<string, SandboxProcess>();
  private _project: Promise<string>;
  private _started: Promise<void> | null = null;
  private _starting = false;
  private _following = false;
  private _closed = false;
  private _events: AbortController | null = null;
  private _state: SandboxState | null = null;

  /** Ends the wait before the next look at the event feed. */
  private _lookNow: () => void = () => undefined;

  /** When each preview's link expires. */
  private readonly _links = new Map<number, number>();

  /** Watchers that still have to hear about the files that were there before them. */
  private readonly _unsent = new Set<(events: WatchEvent[]) => void>();

  /** False with a runner from before /touch existed. */
  private _canTouch = true;

  constructor(
    project: Promise<string>,
    private readonly _fetch: typeof fetch = (...args) => fetch(...args),
    private readonly _hooks: RuntimeHooks = {},
  ) {
    this._project = project;
    this.fs = new DevrFileSystem(this);
    this.internal = {
      watchPaths: (_options, callback) => {
        this._watchers.add(callback);

        // A watcher first hears about every file already in the sandbox (a project reopened).
        void this._sendExisting(callback);

        return () => {
          this._unsent.delete(callback);
          this._watchers.delete(callback);
        };
      },
    };
  }

  /** Calls the project's sandbox; starts it first, and again if it was paused meanwhile. */
  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    await this.ready();

    let result: T;

    try {
      result = await this._call<T>(method, path, body);
    } catch (error) {
      if ((error as RuntimeError).code !== 'at_capacity') {
        throw error;
      }

      // Paused, and its slot is taken: wait in line like any other start.
      await this._restart();
      result = await this._call<T>(method, path, body);
    }

    if (this._state?.kind === 'paused') {
      // The call woke it.
      this._setState({ kind: 'running' });
      this._lookNow();
    }

    return result;
  }

  /** Reads something about a sandbox that should already be running; never starts one. */
  peek<T>(path: string, options: { raw?: boolean; signal?: AbortSignal } = {}): Promise<T> {
    return this._call<T>('GET', path, undefined, options);
  }

  private async _call<T>(
    method: string,
    path: string,
    body?: unknown,
    { raw = false, signal }: { raw?: boolean; signal?: AbortSignal } = {},
  ): Promise<T> {
    const project = await this._project;

    const response = await this._fetch(`/api/sandbox/${encodeURIComponent(project)}/${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal,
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

  /** Starts the sandbox; someone who may only view the project joins it when it is already running. */
  private async _open() {
    if (this._hooks.mayStart?.(await this._project) ?? true) {
      await this._call('POST', 'start');
      return;
    }

    const { status } = await this._call<{ status?: string }>('GET', 'status');

    if (status !== 'running') {
      throw new RuntimeError('This project is not running right now.', 'not_running', 409);
    }
  }

  /** Opens the sandbox and the live event feed, once. */
  ready(): Promise<void> {
    if (!this._started) {
      const started = this._start();
      this._started = started;

      started.catch(() => {
        // A failed start is retried by the next call.
        if (this._started === started) {
          this._started = null;
        }
      });
    }

    return this._started;
  }

  private async _start() {
    const until = Date.now() + QUEUE_WAIT_MS;

    let failures = 0;
    let delay = START_RETRY_MS.first;

    this._starting = true;
    this._setState({ kind: 'starting' });

    try {
      for (;;) {
        try {
          await this._open();
          break;
        } catch (error) {
          const { message, code } = error as RuntimeError;
          const queued = code === 'at_capacity';

          failures += queued ? 0 : 1;

          if (this._closed || !mayPass(error) || failures >= START_ATTEMPTS || Date.now() > until) {
            this._setState({ kind: 'failed', message, refused: !mayPass(error) });
            throw error;
          }

          this._setState(queued ? { kind: 'queued', message } : { kind: 'starting' });
        }

        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, START_RETRY_MS.most);
      }
    } finally {
      this._starting = false;
    }

    this._setState({ kind: 'running' });

    if (this._following) {
      this._lookNow();
    } else {
      this._following = true;
      void this._followEvents();
    }

    this._sendUnsent();
  }

  private _restart(): Promise<void> {
    if (!this._starting) {
      this._started = null;
    }

    return this.ready();
  }

  /** Starts a paused sandbox, or tries a failed start again. */
  async resume(): Promise<void> {
    if (this._state?.kind !== 'running') {
      await this._restart();
    }
  }

  private _setState(state: SandboxState) {
    this._state = state;
    this._hooks.onState?.(state);
  }

  /**
   * Someone is looking at the project: keeps its sandbox running (without starting a paused one)
   * and its preview links valid.
   */
  async heartbeat(): Promise<void> {
    if (this._state?.kind !== 'running') {
      return;
    }

    try {
      if (this._canTouch) {
        const { status } = await this._call<{ status?: string }>('POST', 'touch');

        if (status === 'stopped') {
          this._pause();
          return;
        }
      } else {
        await this._call('GET', 'ports');
      }
    } catch (error) {
      if ((error as RuntimeError).status === 404) {
        this._canTouch = false;
        await this._call('GET', 'ports').catch(() => undefined);
      }
    }

    await this.refreshPreviews();
  }

  /** Replaces preview links that run out (or, with `all`, every one of them). */
  async refreshPreviews({ all = false } = {}): Promise<void> {
    let expired = all;

    for (const [port, expiresAt] of [...this._links]) {
      const left = expiresAt - Date.now();

      if (all || left < LINK_LEFT_MS) {
        try {
          await this._openLink(port);
          expired ||= left <= 0;
        } catch (error) {
          console.warn('[runtime] preview link failed for port', port, (error as Error)?.message);
        }
      }
    }

    if (expired) {
      this._hooks.onPreviewReload?.();
    }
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

    const started = await this.call<{ id: string }>('POST', 'exec', {
      command: line,
      cwd,
      env,
      ...(options.purpose ? { purpose: options.purpose } : interactive ? { purpose: 'terminal' } : {}),
    });

    const process = new SandboxProcess(this, started.id, interactive || options.purpose === 'run');
    this._processes.set(started.id, process);
    void process.exit.then(() => this._processes.delete(started.id));

    return process;
  }

  get closed() {
    return this._closed;
  }

  teardown() {
    this._closed = true;
    this._events?.abort();
    this._lookNow();
  }

  /* ---- live events: files, ports, processes ---- */

  private async _followEvents() {
    let delay = 500;

    while (!this._closed) {
      this._events = new AbortController();

      try {
        // `passive`: this feed may stay open in a hidden tab; `heartbeat` says when someone looks.
        const response = await this.peek<Response>('events?passive=1', { raw: true, signal: this._events.signal });

        delay = 500;

        for await (const event of readEvents<any>(response.body!)) {
          await this._handle(event);
        }
      } catch (error) {
        if (this._closed) {
          return;
        }

        const { code, message } = error as RuntimeError;

        if (code === 'stopped') {
          this._pause();
        } else {
          if (code === 'at_capacity' && !this._starting) {
            this._setState({ kind: 'queued', message });
          }

          console.warn('[runtime] event feed interrupted; reconnecting', message);
        }
      }

      const paused = this._state?.kind === 'paused';

      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);

        this._lookNow = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this._lookNow = () => undefined;
      delay = Math.min(delay * 2, paused ? PAUSED_CHECK_MS : 10_000);
    }
  }

  /** The sandbox was stopped: its servers and commands are gone; its files are kept. */
  private _pause() {
    if (this._starting || this._state?.kind === 'paused') {
      return;
    }

    this._setState({ kind: 'paused' });

    for (const port of [...this._previews.keys()]) {
      void this._port(port, false);
    }

    for (const process of this._processes.values()) {
      void process.check();
    }
  }

  private async _handle(event: any) {
    if (event.type === 'process') {
      // The event feed is the truth about exits: a command's own stream can be cut before its last event.
      if (event.status === 'exited') {
        this._processes.get(event.id)?.ended(event);
      }
    } else if (event.type === 'hello') {
      if (!this._starting) {
        this._setState({ kind: 'running' });
      }

      this._sendUnsent();

      const running = new Set(
        (event.processes ?? []).filter((item: any) => item.status === 'running').map((item: any) => item.id),
      );

      // Whatever finished while the feed was down: ask, since a command may be newer than this list.
      for (const [id, process] of this._processes) {
        if (!running.has(id)) {
          void process.check();
        }
      }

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
      this._links.delete(port);

      if (origin) {
        this._emit('port', port, 'close', origin);
      }

      return;
    }

    // Reported again while it is on screen: the server came back, and the page may be an error.
    const known = this._previews.has(port);

    try {
      const origin = await this._openLink(port);

      this._previews.set(port, origin);
      this._emit('port', port, 'open', origin);
      this._emit('server-ready', port, origin);

      if (known) {
        this._hooks.onPreviewReload?.();
      }
    } catch (error) {
      console.warn('[runtime] preview link failed for port', port, (error as Error)?.message);
    }
  }

  /** Gets a preview link and sets its cookie, without asking the app for anything. */
  private async _openLink(port: number): Promise<string> {
    const link = await this._call<{ url: string; origin: string; expiresAt?: string }>('POST', 'preview-link', {
      port,
      open: true,
    });

    await this._fetch(link.url, { mode: 'no-cors', credentials: 'include' }).catch(() => undefined);

    const expiresAt = Date.parse(link.expiresAt ?? '');

    if (Number.isFinite(expiresAt)) {
      this._links.set(port, expiresAt);
    }

    return link.origin;
  }

  /** Watchers whose first list of files failed get it as soon as the sandbox answers again. */
  private _sendUnsent() {
    for (const callback of this._unsent) {
      this._unsent.delete(callback);
      void this._sendExisting(callback);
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
      if (this._watchers.has(callback)) {
        this._unsent.add(callback);
      }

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

/** Output still arriving after a command's exit ends once nothing came for this long. */
const LAST_OUTPUT_MS = 2000;

/** Wait between attempts to follow a command again. */
const FOLLOW_RETRY_MS = { first: 500, most: 10_000 };

/** Refusals that another attempt cannot change. */
const FINAL_STATUSES = new Set([400, 401, 403]);

type ExitEvent = { exitCode?: number | null; signal?: string | null };

const exitCodeOf = (event: ExitEvent) => event.exitCode ?? (event.signal ? 130 : 1);

/**
 * One command in the sandbox. Its output stream may be cut (a proxy limit, a lost network) while
 * the command keeps running, so a stream that ends without an exit is followed again from where it
 * stopped, and the exit is taken from whichever says it first: the stream, the event feed or the
 * command's own state.
 */
class SandboxProcess implements RuntimeProcess {
  readonly output: ReadableStream<string>;
  readonly input: WritableStream<string>;
  readonly exit: Promise<number>;

  private _pending = '';
  private _flushing: Promise<void> = Promise.resolve();
  private _timer: ReturnType<typeof setTimeout> | null = null;

  private _settle!: (code: number) => void;
  private _exited = false;
  private _closed = false;
  private _controller!: ReadableStreamDefaultController<string>;

  /** Characters of the command's output already shown; a new stream repeats them first. */
  private _shown = 0;
  private _outputAt = 0;
  private _stream: AbortController | null = null;

  constructor(
    private readonly _runtime: DevrRuntime,
    readonly id: string,

    /** A terminal or dev server, whose stream may stay open in a hidden tab. */
    private readonly _passive = false,
  ) {
    this.exit = new Promise((resolve) => (this._settle = resolve));

    this.output = new ReadableStream<string>({
      start: (controller) => {
        this._controller = controller;
      },
      cancel: () => {
        this._closed = true;
        this._stream?.abort();
      },
    });

    void this._follow();

    // Keystrokes are sent in small batches, in order.
    this.input = new WritableStream<string>({
      write: (data) => {
        this._pending += data;
        this._timer ??= setTimeout(() => this._flush(), 8);
      },
    });
  }

  /** The command exited. Output still on its way gets a moment to arrive. */
  ended(event: ExitEvent) {
    if (this._exited) {
      return;
    }

    this._exited = true;
    this._settle(exitCodeOf(event));
    this._outputAt = Date.now();
    this._finishWhenQuiet();
  }

  private _finishWhenQuiet() {
    setTimeout(() => {
      if (Date.now() - this._outputAt >= LAST_OUTPUT_MS) {
        this._finish();
      } else if (!this._closed) {
        this._finishWhenQuiet();
      }
    }, LAST_OUTPUT_MS);
  }

  /** Asks the sandbox how the command is doing. True when there is nothing left to follow. */
  async check(): Promise<boolean> {
    if (this._exited) {
      return true;
    }

    try {
      const state = await this._runtime.peek<ExitEvent & { status?: string }>(`exec/${this.id}`);

      if (state.status === 'exited') {
        this.ended(state);
        return true;
      }
    } catch (error) {
      const { code, status, message } = error as RuntimeError;

      // The sandbox was stopped (or started afresh since): nothing that ran in it is left.
      if (code === 'ENOENT' || code === 'stopped') {
        this._lost('the sandbox was paused, so this command stopped');
        return true;
      }

      if (FINAL_STATUSES.has(status)) {
        this._lost(`the sandbox connection was lost: ${message}`);
        return true;
      }
    }

    return this._exited;
  }

  private _lost(reason: string) {
    if (!this._exited) {
      this._enqueue(`\r\n[${reason}]\r\n`);
      this.ended({ exitCode: 1 });
    }

    this._finish();
  }

  private async _follow() {
    let delay = FOLLOW_RETRY_MS.first;

    while (!this._closed && !this._runtime.closed) {
      const before = this._shown;

      try {
        if (await this._readStream()) {
          this._finish();
          return;
        }
      } catch {
        // A lost connection says nothing about the command; its own state does.
      }

      if (this._closed || (await this.check())) {
        // `ended` closes the output shortly; a replay that was cut is not worth more waiting.
        return;
      }

      if (this._shown > before) {
        delay = FOLLOW_RETRY_MS.first;
      }

      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, FOLLOW_RETRY_MS.most);
    }
  }

  /** Follows the output until its stream ends; true when it ended with the command's exit. */
  private async _readStream(): Promise<boolean> {
    this._stream = new AbortController();

    const response = await this._runtime.peek<Response>(`exec/${this.id}/stream${this._passive ? '?passive=1' : ''}`, {
      raw: true,
      signal: this._stream.signal,
    });

    // The sandbox repeats what it kept from the start; only the part not shown yet is new.
    let at = 0;

    for await (const event of readEvents<any>(response.body!)) {
      if (event.type === 'output') {
        if (event.stream === 'system') {
          // Early output was dropped. A sandbox that does not say where pieces start repeats what it kept.
          if (this._shown === 0) {
            this._enqueue(event.data);
          }

          at = this._shown;
          continue;
        }

        // Newer sandboxes say where each piece starts, which stays right once early output is dropped.
        const start = typeof event.at === 'number' ? event.at : at;
        at = start + event.data.length;
        this._outputAt = Date.now();

        if (at > this._shown) {
          this._enqueue(event.data.slice(Math.max(0, this._shown - start)));
          this._shown = at;
        }
      } else if (event.type === 'exit') {
        this.ended(event);
        return true;
      }
    }

    return false;
  }

  private _enqueue(text: string) {
    if (!this._closed) {
      this._controller.enqueue(text);
    }
  }

  private _finish() {
    if (this._closed) {
      return;
    }

    this._closed = true;
    this._stream?.abort();
    this._controller.close();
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
