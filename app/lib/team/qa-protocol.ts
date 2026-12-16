import { z } from 'zod';

/*
 * The QA command channel between Studio and the app under test.
 *
 * Studio opens the app in a dedicated, invisible QA frame (window name
 * QA_FRAME_NAME) and sends it fixed commands with postMessage. The agent in
 * public/inspector-script.js answers only in that frame, only to messages
 * from its parent window at the Studio origin, and only for the commands
 * below with plain-value arguments. No message ever carries code to run.
 *
 *   Studio → app   { type: 'DEVR_QA', id, cmd, args }
 *   app → Studio   { type: 'DEVR_QA_REPLY', id, ok, data?, error? }
 *   app → Studio   { type: 'DEVR_QA_READY', path }   (each page load)
 *
 * Every command is time-boxed on both sides: the app caps its own waiting,
 * and Studio rejects a command that gets no reply in time.
 *
 * A page load ends the agent that was listening: a command still waiting
 * when the next DEVR_QA_READY arrives can never be answered, so it is
 * rejected with QaPageChangedError at once. `reload` answers first and then
 * reloads; Studio waits for the new page's READY before the next command.
 */

export const QA_FRAME_NAME = 'devr-qa';
export const QA_MESSAGE = 'DEVR_QA';
export const QA_REPLY = 'DEVR_QA_REPLY';
export const QA_READY = 'DEVR_QA_READY';

/** Must match HANDLERS in public/inspector-script.js (a test keeps them in step). */
export const QA_COMMANDS = [
  'ping',
  'snapshot',
  'findText',
  'click',
  'fill',
  'fillForm',
  'submit',
  'validation',
  'diagnostics',
  'layout',
  'request',
  'scheme',
  'contrast',
  'navigate',
  'reload',
  'storage',
] as const;

export type QaCommand = (typeof QA_COMMANDS)[number];
export type QaArgs = Record<string, string | number | boolean>;

export const MAX_ARGS = 8;
export const MAX_ARG_CHARS = 500;
export const DEFAULT_COMMAND_TIMEOUT_MS = 10_000;

/** The same rules the app side applies; Studio checks before sending so a bad command fails loudly here. */
export function validateQaArgs(args: unknown): QaArgs | null {
  if (args === undefined || args === null) {
    return {};
  }

  if (typeof args !== 'object' || Array.isArray(args)) {
    return null;
  }

  const entries = Object.entries(args as Record<string, unknown>);

  if (entries.length > MAX_ARGS) {
    return null;
  }

  const clean: QaArgs = {};

  for (const [key, value] of entries) {
    if (!/^[a-zA-Z]{1,24}$/.test(key) || !isAllowedArgValue(value)) {
      return null;
    }

    clean[key] = value;
  }

  return clean;
}

/** Short strings, finite numbers and booleans are the only values a command may carry. */
function isAllowedArgValue(value: unknown): value is string | number | boolean {
  switch (typeof value) {
    case 'string':
      return value.length <= MAX_ARG_CHARS;
    case 'number':
      return Number.isFinite(value);
    case 'boolean':
      return true;
    default:
      return false;
  }
}

export function isQaCommand(value: unknown): value is QaCommand {
  return typeof value === 'string' && (QA_COMMANDS as readonly string[]).includes(value);
}

export function qaMessage(id: string, cmd: QaCommand, args: unknown) {
  const clean = validateQaArgs(args);

  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !isQaCommand(cmd) || !clean) {
    throw new Error(`Invalid QA command ${String(cmd)}`);
  }

  return { type: QA_MESSAGE, id, cmd, args: clean };
}

/*
 * Replies come from the app's own page, so they are untrusted: only the
 * envelope is checked here, and each reader treats `data` defensively.
 */
export const qaReplySchema = z.object({
  type: z.literal(QA_REPLY),
  id: z.string().max(64),
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().max(1000).optional(),
});

export type QaReply = z.infer<typeof qaReplySchema>;

export class QaTimeoutError extends Error {
  constructor(command: string, ms: number) {
    super(`No answer to ${command} within ${Math.round(ms / 1000)}s`);
    this.name = 'QaTimeoutError';
  }
}

export class QaCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QaCommandError';
  }
}

/** The page loaded again (a reload, a form post, a redirect) before it answered. */
export class QaPageChangedError extends Error {
  constructor(command: string) {
    super(`The page loaded again before answering ${command}`);
    this.name = 'QaPageChangedError';
  }
}

/**
 * Errors that come from the tester itself, not from the app: no answer in
 * time, the page changing under a command, or the run being stopped. A step
 * that ends this way is "not checked", never a failure to fix.
 */
export function isHarnessError(error: unknown): boolean {
  if (error instanceof QaTimeoutError || error instanceof QaPageChangedError) {
    return true;
  }

  return (
    error instanceof QaCommandError && (/^TIMEOUT:/.test(error.message) || error.message === 'The check was stopped')
  );
}

/** A command still waiting for its reply. `settle` stops its clock and delivers the outcome. */
interface Waiting {
  cmd: string;
  settle: (outcome: { value: unknown } | { failure: Error }) => void;
}

/** Request/reply over postMessage with ids and a timeout per command. Transport-agnostic for tests. */
export class QaChannel {
  #waiting = new Map<string, Waiting>();
  #sent = 0;
  #closed = false;

  constructor(
    private readonly _post: (message: ReturnType<typeof qaMessage>) => void,
    private readonly _prefix = Math.random().toString(36).slice(2, 8),
  ) {}

  send(cmd: QaCommand, args: QaArgs = {}, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS): Promise<unknown> {
    if (this.#closed) {
      return Promise.reject(new QaCommandError('The check was stopped'));
    }

    this.#sent += 1;

    const id = `${this._prefix}-${this.#sent}`;
    const message = qaMessage(id, cmd, args);
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();

    const settle: Waiting['settle'] = (outcome) => {
      globalThis.clearTimeout(clock);
      this.#waiting.delete(id);

      if ('failure' in outcome) {
        reject(outcome.failure);
      } else {
        resolve(outcome.value);
      }
    };

    const clock = globalThis.setTimeout(() => settle({ failure: new QaTimeoutError(cmd, timeoutMs) }), timeoutMs);

    this.#waiting.set(id, { cmd, settle });

    try {
      this._post(message);
    } catch (thrown) {
      settle({ failure: thrown instanceof Error ? thrown : new QaCommandError(String(thrown)) });
    }

    return promise;
  }

  /** Feed every message from the QA frame here; returns true when it answered a pending command. */
  receive(data: unknown): boolean {
    const reply = qaReplySchema.safeParse(data);
    const waiting = reply.success ? this.#waiting.get(reply.data.id) : undefined;

    if (!reply.success || !waiting) {
      return false;
    }

    const { ok, data: value, error } = reply.data;
    waiting.settle(ok ? { value } : { failure: new QaCommandError(error || `${waiting.cmd} failed`) });

    return true;
  }

  get pendingCount() {
    return this.#waiting.size;
  }

  /** A new page said it is ready: whatever the previous page was asked will never be answered. */
  pageChanged() {
    this.#failEverything((cmd) => new QaPageChangedError(cmd));
  }

  close() {
    this.#closed = true;
    this.#failEverything(() => new QaCommandError('The check was stopped'));
  }

  #failEverything(reason: (cmd: string) => Error) {
    for (const waiting of [...this.#waiting.values()]) {
      waiting.settle({ failure: reason(waiting.cmd) });
    }
  }
}

/** Rejects when `promise` takes longer than `ms`; never leaves a step hanging. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  const deadline = Promise.withResolvers<never>();
  const clock = globalThis.setTimeout(() => deadline.reject(new QaTimeoutError(label, ms)), ms);

  try {
    return await Promise.race([promise, deadline.promise]);
  } finally {
    globalThis.clearTimeout(clock);
  }
}

export const STUDIO_ORIGIN_PLACEHOLDER = "'%%DEVR_STUDIO_ORIGIN%%'";

/** The preview script with the Studio origin filled in, so its QA agent answers only Studio. */
export function withStudioOrigin(script: string, origin: string) {
  return script.replace(STUDIO_ORIGIN_PLACEHOLDER, JSON.stringify(origin));
}
