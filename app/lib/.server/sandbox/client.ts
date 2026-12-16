/*
 * The Studio's side of Devr Sandboxes: every project runs in its own container, managed by the
 * sandbox runner (sandbox/runner). Only server code holds the runner secret; browsers never get
 * it or a sandbox's agent token. See docs/sandboxes.md.
 */

export interface SandboxConfig {
  runnerUrl: string;
  secret: string;
}

export function sandboxConfig(env: Record<string, string | undefined>): SandboxConfig | null {
  const runnerUrl = env.SANDBOX_RUNNER_URL?.trim().replace(/\/+$/, '') ?? '';
  const secret = env.SANDBOX_RUNNER_SECRET?.trim() ?? '';

  if (!/^https?:\/\//.test(runnerUrl) || secret.length < 32) {
    return null;
  }

  return { runnerUrl, secret };
}

export class SandboxError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SandboxError';
  }
}

export type SandboxStatus = 'running' | 'stopped' | 'absent';

export interface SandboxLimits {
  memoryMb?: number;
  cpus?: number;
  pids?: number;
}

export interface FileEntry {
  path: string;
  type: 'file' | 'dir' | 'link';
  size?: number;
}

export interface FileContent {
  path: string;
  encoding: 'utf8' | 'base64';
  content: string;
  size: number;
}

export interface Edit {
  old: string;
  new: string;
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface Command {
  id: string;
  command: string;
  cwd: string;
  status: 'running' | 'exited';
  exitCode: number | null;
  signal: string | null;
  startedAt: string;
  endedAt: string | null;
}

export type CommandEvent =
  | { type: 'output'; stream: 'stdout' | 'stderr' | 'system'; data: string }
  | { type: 'exit'; exitCode: number | null; signal: string | null };

export type SandboxEvent =
  | { type: 'hello'; ports: number[]; processes: Command[] }
  | { type: 'files'; paths: string[]; more: boolean }
  | { type: 'port'; port: number; open: boolean }
  | ({ type: 'process' } & Command);

const ID = /^[a-z0-9][a-z0-9-]{2,62}$/;
const TIMEOUT_MS = 30_000;

/** Creating or waking a sandbox: Docker, then the agent inside, on a busy server. */
const START_TIMEOUT_MS = 90_000;
const START = /^\/sandboxes\/[^/]+\/start$/;

/** Sandboxes are named after the project they run. */
export function sandboxId(projectId: string): string {
  const id = String(projectId).toLowerCase();

  if (!ID.test(id)) {
    throw new SandboxError(400, 'bad_id', 'That project id cannot name a sandbox.');
  }

  return id;
}

/** Server-sent events from a response body, one parsed `data:` block at a time. */
export async function* readEvents<T>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const decoder = new TextDecoder();
  const reader = body.getReader();

  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();

      if (done) {
        return;
      }

      buffer += decoder.decode(value, { stream: true });

      let end = buffer.indexOf('\n\n');

      while (end !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);

        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6))
          .join('\n');

        if (data) {
          yield JSON.parse(data) as T;
        }

        end = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
    await body.cancel().catch(() => undefined);
  }
}

export class SandboxClient {
  constructor(
    private readonly _config: SandboxConfig,
    private readonly _fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  private async _request(
    method: string,
    path: string,
    { body, stream = false, signal }: { body?: unknown; stream?: boolean; signal?: AbortSignal } = {},
  ): Promise<Response> {
    let response: Response;

    try {
      response = await this._fetchImpl(`${this._config.runnerUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this._config.secret}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),

        // The runner never redirects; a redirect is refused rather than followed.
        redirect: 'manual',
        signal: signal ?? (stream ? undefined : AbortSignal.timeout(START.test(path) ? START_TIMEOUT_MS : TIMEOUT_MS)),
      });
    } catch {
      throw new SandboxError(503, 'unreachable', 'The sandbox service is not reachable right now.');
    }

    if (response.status >= 300 && response.status < 400) {
      throw new SandboxError(502, 'unexpected_redirect', 'The sandbox service answered in an unexpected way.');
    }

    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;

      // The runner and the agent write short, safe messages; anything else stays generic.
      throw new SandboxError(
        response.status,
        typeof detail?.code === 'string' ? detail.code : 'sandbox_error',
        typeof detail?.error === 'string' ? detail.error.slice(0, 300) : 'The sandbox could not do that.',
      );
    }

    return response;
  }

  private async _json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await (await this._request(method, path, { body })).json()) as T;
  }

  private _agent(projectId: string, path: string) {
    return `/sandboxes/${sandboxId(projectId)}/agent${path}`;
  }

  /**
   * One call passed through as it is (`target` below /sandboxes/:id, e.g. `/agent/files`).
   * The caller has already checked who may make it (see access.ts).
   */
  forward(
    projectId: string,
    method: string,
    target: string,
    {
      search = '',
      body,
      stream = false,
      signal,
    }: { search?: string; body?: unknown; stream?: boolean; signal?: AbortSignal } = {},
  ): Promise<Response> {
    return this._request(method, `/sandboxes/${sandboxId(projectId)}${target}${search}`, { body, stream, signal });
  }

  /* ---- the sandbox itself ---- */

  start(projectId: string, limits: SandboxLimits = {}) {
    return this._json<{ id: string; status: SandboxStatus }>(
      'POST',
      `/sandboxes/${sandboxId(projectId)}/start`,
      limits,
    );
  }

  status(projectId: string) {
    return this._json<{ id: string; status: SandboxStatus; lastUsedAt: string | null }>(
      'GET',
      `/sandboxes/${sandboxId(projectId)}`,
    );
  }

  stop(projectId: string) {
    return this._json<{ id: string; status: SandboxStatus }>('POST', `/sandboxes/${sandboxId(projectId)}/stop`);
  }

  /** Removes the sandbox and every file in it. */
  destroy(projectId: string) {
    return this._json<{ id: string; status: SandboxStatus }>('DELETE', `/sandboxes/${sandboxId(projectId)}`);
  }

  previewLink(projectId: string, options: { port?: number; path?: string } = {}) {
    return this._json<{ url: string; expiresAt: string }>(
      'POST',
      `/sandboxes/${sandboxId(projectId)}/preview-link`,
      options,
    );
  }

  /* ---- files ---- */

  listFiles(projectId: string, dir = '.') {
    return this._json<{ entries: FileEntry[]; truncated: boolean }>(
      'GET',
      this._agent(projectId, `/files?dir=${encodeURIComponent(dir)}`),
    );
  }

  readFile(projectId: string, path: string) {
    return this._json<FileContent>('GET', this._agent(projectId, `/file?path=${encodeURIComponent(path)}`));
  }

  writeFile(projectId: string, path: string, content: string, encoding: 'utf8' | 'base64' = 'utf8') {
    return this._json<{ path: string; size: number }>('PUT', this._agent(projectId, '/file'), {
      path,
      content,
      encoding,
    });
  }

  editFile(projectId: string, path: string, edits: Edit[]) {
    return this._json<{ path: string; size: number }>('POST', this._agent(projectId, '/edit'), { path, edits });
  }

  remove(projectId: string, path: string) {
    return this._json<{ path: string }>('DELETE', this._agent(projectId, `/file?path=${encodeURIComponent(path)}`));
  }

  move(projectId: string, from: string, to: string) {
    return this._json<{ from: string; to: string }>('POST', this._agent(projectId, '/move'), { from, to });
  }

  search(projectId: string, query: { query: string; regex?: boolean; caseSensitive?: boolean; dir?: string }) {
    return this._json<{ matches: SearchMatch[]; truncated: boolean }>('POST', this._agent(projectId, '/search'), query);
  }

  /* ---- commands ---- */

  run(
    projectId: string,
    command: string,
    options: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {},
  ) {
    return this._json<Command>('POST', this._agent(projectId, '/exec'), { command, ...options });
  }

  command(projectId: string, commandId: string) {
    return this._json<Command>('GET', this._agent(projectId, `/exec/${encodeURIComponent(commandId)}`));
  }

  commands(projectId: string) {
    return this._json<{ processes: Command[] }>('GET', this._agent(projectId, '/exec'));
  }

  /** Everything the command printed so far, then live output, ending with its exit. */
  async *follow(projectId: string, commandId: string, signal?: AbortSignal): AsyncGenerator<CommandEvent> {
    const response = await this._request(
      'GET',
      this._agent(projectId, `/exec/${encodeURIComponent(commandId)}/stream`),
      {
        stream: true,
        signal,
      },
    );

    yield* readEvents<CommandEvent>(response.body!);
  }

  /** Runs a command to the end and returns its output (capped) and exit code. */
  async runToEnd(
    projectId: string,
    command: string,
    options: { cwd?: string; timeoutMs?: number; maxOutput?: number } = {},
  ): Promise<{ exitCode: number | null; signal: string | null; output: string; truncated: boolean }> {
    const { maxOutput = 64 * 1024, ...runOptions } = options;
    const started = await this.run(projectId, command, runOptions);

    let output = '';
    let truncated = false;

    for await (const event of this.follow(projectId, started.id)) {
      if (event.type === 'output') {
        output += event.data;

        if (output.length > maxOutput) {
          // Keep the end: errors are usually last.
          output = output.slice(-maxOutput);
          truncated = true;
        }
      } else {
        return { exitCode: event.exitCode, signal: event.signal, output, truncated };
      }
    }

    throw new SandboxError(502, 'stream_ended', 'The command output ended before the command did.');
  }

  input(projectId: string, commandId: string, data: string) {
    return this._json<Command>('POST', this._agent(projectId, `/exec/${encodeURIComponent(commandId)}/input`), {
      data,
    });
  }

  kill(projectId: string, commandId: string) {
    return this._json<Command>('POST', this._agent(projectId, `/exec/${encodeURIComponent(commandId)}/kill`));
  }

  /* ---- what is happening ---- */

  ports(projectId: string) {
    return this._json<{ ports: number[] }>('GET', this._agent(projectId, '/ports'));
  }

  async *events(projectId: string, signal?: AbortSignal): AsyncGenerator<SandboxEvent> {
    const response = await this._request('GET', this._agent(projectId, '/events'), { stream: true, signal });

    yield* readEvents<SandboxEvent>(response.body!);
  }
}
