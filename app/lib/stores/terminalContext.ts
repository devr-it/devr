/*
 * Terminal snippets the user pins to the next chat message, plus a short log of the
 * commands Devr ran on their behalf. Everything stored here passes through the
 * secret scrubber first, because it may end up in a model prompt.
 */
import * as nano from 'nanostores';

/** Which part of a terminal a pinned snippet came from. */
export type TerminalContextKind = 'command' | 'error' | 'last-lines' | 'selection' | 'session';

/** Every stored item: a fresh id plus the tab it came from. */
type FromTerminal = { readonly id: string; terminalName: string };

/** One command Devr ran, with its (scrubbed, trimmed) output. */
export type TerminalCommandRecord = FromTerminal & {
  command: string;
  output: string;
  exitCode: number;

  /** Epoch milliseconds. */
  createdAt: number;
};

/** A snippet pinned to the next chat message. */
export type TerminalContextAttachment = FromTerminal & {
  kind: TerminalContextKind;
  text: string;
  lineCount: number;

  /** Rough size in model tokens (characters / 4). */
  tokenEstimate: number;

  /** Set for 'command' and 'error' snippets. */
  command?: string;
  exitCode?: number;
};

/** Snippets waiting to ride along with the next prompt. */
export const terminalContextAttachments = nano.atom<TerminalContextAttachment[]>([]);

/** Most recent command first; capped at {@link HISTORY_LIMIT} entries. */
export const terminalCommandHistory = nano.atom<TerminalCommandRecord[]>([]);

const freshId = () => globalThis.crypto.randomUUID();

const CHAR_BUDGET = 24_000;
const HISTORY_LIMIT = 20;
const HEAD_SHARE = 0.65;
const CHARS_PER_TOKEN = 4;
const MASK = '[REDACTED]';
const EMPTY_COMMAND_OUTPUT = '[no terminal output captured]';

/* `NAME=value` / `name: value` where the name hints at a credential. */
const SENSITIVE_NAME = String.raw`\b\w*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH)\w*\s*[:=]\s*`;

type Scrubber = [pattern: RegExp, replacement: string];

const SCRUBBERS: Scrubber[] = [
  // bearer tokens go first: `Authorization: Bearer x` would otherwise only lose the word Bearer
  [/(\bBearer\s+)[\w.~+=-]+/gi, `$1${MASK}`],

  // quoted value first so the quotes vanish together with the secret
  [new RegExp(`(${SENSITIVE_NAME})(["'])(.*?)\\2`, 'gi'), `$1${MASK}`],
  [new RegExp(`(${SENSITIVE_NAME})[^\\s,;]+`, 'gi'), `$1${MASK}`],
  [/(\b(?:DATABASE_URL|POSTGRES_URL|REDIS_URL|MONGODB_URI)\s*[:=]\s*)[^\s,;]+/gi, `$1${MASK}`],

  // user:password@host inside connection strings keeps user and host
  [/(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^:/\s]+:)[^@/\s]+(@)/gi, `$1${MASK}$2`],

  // well-known token shapes, wherever they appear
  [
    new RegExp(
      String.raw`\b(?:` +
        [
          String.raw`sk[-_][\w-]{12,}`,
          String.raw`rk_live_[\w-]{12,}`,
          String.raw`AIza[\w-]{20,}`,
          String.raw`gh[pousr]_\w{20,}`,
          String.raw`github_pat_\w{20,}`,
          String.raw`xox[baprs]-[A-Za-z0-9-]{10,}`,
          String.raw`eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}`,
        ].join('|') +
        String.raw`)\b`,
      'g',
    ),
    MASK,
  ],
];

/** Masks credentials, bearer tokens and connection-string passwords. */
export function redactTerminalSecrets(value: string): string {
  return SCRUBBERS.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value);
}

/** Keeps the start and the end of an oversized capture and notes how much was dropped. */
export function truncateTerminalContext(value: string): string {
  const overflow = value.length - CHAR_BUDGET;

  if (overflow <= 0) {
    return value;
  }

  const head = Math.floor(CHAR_BUDGET * HEAD_SHARE);
  const tail = CHAR_BUDGET - head;
  const note = `[… ${overflow.toLocaleString()} characters omitted …]`;

  return [value.slice(0, head), note, value.slice(value.length - tail)].join('\n\n');
}

function sanitize(text: string): string {
  return truncateTerminalContext(redactTerminalSecrets(text));
}

export function addTerminalContext(
  input: Pick<TerminalContextAttachment, 'command' | 'exitCode' | 'kind' | 'terminalName' | 'text'>,
) {
  const raw = input.text || (input.command ? EMPTY_COMMAND_OUTPUT : '');
  const text = sanitize(raw);

  if (!text.trim()) {
    return;
  }

  const attachment: TerminalContextAttachment = {
    id: freshId(),
    terminalName: input.terminalName,
    kind: input.kind,
    text,
    lineCount: text.split('\n').length,
    tokenEstimate: Math.ceil(text.length / CHARS_PER_TOKEN),
    command: input.command ? redactTerminalSecrets(input.command) : undefined,
    exitCode: input.exitCode,
  };

  terminalContextAttachments.set([...terminalContextAttachments.get(), attachment]);
}

export function removeTerminalContext(attachmentId: string) {
  const remaining = terminalContextAttachments.get().filter(({ id }) => id !== attachmentId);
  terminalContextAttachments.set(remaining);
}

export function clearTerminalContext() {
  terminalContextAttachments.set([]);
}

export function recordTerminalCommand(entry: Omit<TerminalCommandRecord, 'id' | 'createdAt'>) {
  const record: TerminalCommandRecord = {
    ...entry,
    id: freshId(),
    createdAt: new Date().getTime(),
    command: redactTerminalSecrets(entry.command),
    output: sanitize(entry.output),
  };

  const history = [record, ...terminalCommandHistory.get()];
  terminalCommandHistory.set(history.slice(0, HISTORY_LIMIT));
}
