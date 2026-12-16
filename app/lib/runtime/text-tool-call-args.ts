import { WORK_DIR } from '~/utils/constants';

/*
 * Reading the body of a tool call a model printed as text. Two families:
 *
 *   native:  write(path="src/a.ts", content="...")   (one or more, optionally in [ ])
 *   xml:     <function=write><parameter=path>src/a.ts</parameter><parameter=content>...</parameter></function>
 *            <function=anything>{"path": "...", "content": "..."}</function>
 *
 * Only file writes are understood. Every path is confined to the project
 * folder; anything that could leave it is refused.
 */

export interface PrintedFileWrite {
  filePath: string;
  content: string;
}

const ESCAPES: Record<string, string> = {
  '0': '\0',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
};

/** The character an escape sequence `\<char>` stands for; unknown escapes stand for the char itself. */
function unescapeChar(char: string): string {
  return ESCAPES[char] ?? char;
}

const SAFE_PATH = /^[A-Za-z0-9_./-]+$/;

/**
 * An absolute project path for a printed path, or undefined when it is empty,
 * absolute outside the project, climbs with "..", or uses unusual characters.
 */
export function projectWritePath(raw: string): string | undefined {
  const slashed = raw.trim().replace(/\\/g, '/');
  const projectPrefix = `${WORK_DIR}/`;
  const relative = slashed.startsWith(projectPrefix) ? slashed.slice(projectPrefix.length) : slashed;

  if (relative === '' || relative.startsWith('/')) {
    return undefined;
  }

  const segments = relative.split('/');

  if (segments.includes('..')) {
    return undefined;
  }

  const cleaned = segments.filter((segment) => segment !== '' && segment !== '.').join('/');

  return cleaned !== '' && SAFE_PATH.test(cleaned) ? `${WORK_DIR}/${cleaned}` : undefined;
}

/** Decodes backslash escapes in free text; a lone trailing backslash stays. */
export function unescapeText(text: string): string {
  return text.replace(/\\([\s\S])/g, (_whole, char: string) => unescapeChar(char));
}

/** A small cursor over the call text. */
class Reader {
  constructor(
    readonly text: string,
    public at = 0,
  ) {}

  get done(): boolean {
    return this.at >= this.text.length;
  }

  peek(): string | undefined {
    return this.text[this.at];
  }

  skipSpace(): void {
    while (!this.done && /\s/.test(this.text[this.at])) {
      this.at++;
    }
  }

  /** Consumes `pattern` (anchored at the cursor) and returns its match, or null. */
  take(pattern: RegExp): RegExpExecArray | null {
    const match = new RegExp(`^(?:${pattern.source})`, pattern.flags.replace('g', '')).exec(this.text.slice(this.at));

    if (match) {
      this.at += match[0].length;
    }

    return match;
  }

  /** A quoted string with backslash escapes, or undefined when there is none or it never closes. */
  quoted(): string | undefined {
    const literal = this.take(/(["'])((?:\\[\s\S]|(?!\1)[^\\])*)\1/);

    return literal ? unescapeText(literal[2]) : undefined;
  }
}

/** One strict `write(key="value", ...)` call at the reader's cursor. */
function readWriteCall(reader: Reader): PrintedFileWrite | undefined {
  if (!reader.take(/write\s*\(/i)) {
    return undefined;
  }

  const named = new Map<string, string>();

  for (;;) {
    reader.skipSpace();

    if (reader.take(/\)/)) {
      break;
    }

    const key = reader.take(/([A-Za-z_]\w*)\s*=/);

    reader.skipSpace();

    const value = key ? reader.quoted() : undefined;

    if (!key || value === undefined) {
      return undefined;
    }

    // `path` and `filePath` name the same argument; whichever comes last counts.
    named.set(key[1] === 'filePath' ? 'path' : key[1], value);
    reader.skipSpace();

    // Each argument is followed by a comma or the closing parenthesis.
    const after = reader.take(/[,)]/);

    if (!after) {
      return undefined;
    }

    if (after[0] === ')') {
      break;
    }
  }

  const rawPath = named.get('path');
  const content = named.get('content');
  const filePath = rawPath ? projectWritePath(rawPath) : undefined;

  return filePath && content !== undefined ? { filePath, content } : undefined;
}

/** Every strict write call in a native block; empty when any part of the block is not one. */
function readWriteCalls(block: string): PrintedFileWrite[] {
  const reader = new Reader(block);
  const writes: PrintedFileWrite[] = [];

  for (;;) {
    reader.skipSpace();

    while (reader.peek() === '[' || reader.peek() === ']' || reader.peek() === ',') {
      reader.at++;
      reader.skipSpace();
    }

    if (reader.done) {
      return writes;
    }

    const write = readWriteCall(reader);

    if (!write) {
      return [];
    }

    writes.push(write);
  }
}

/*
 * The fallback for one write call whose content holds unescaped quotes: the
 * content runs from its opening quote to the last matching quote before the
 * final parenthesis. A backslash right before that closing quote (a model
 * escaping the closing quote by mistake) is dropped.
 */
function readLooseWriteCall(block: string): PrintedFileWrite | undefined {
  let call = block.trim();

  if (call.startsWith('[') && call.endsWith(']')) {
    call = call.slice(1, -1).trim();
  }

  const parts =
    /^write\s*\(\s*(?:filePath|path)\s*=\s*(['"])(.*?)\1\s*,\s*content\s*=\s*(['"])([\s\S]*)\3\s*\)\s*$/i.exec(call);

  if (!parts) {
    return undefined;
  }

  const filePath = projectWritePath(parts[2]);
  const raw = parts[4].endsWith('\\') ? parts[4].slice(0, -1) : parts[4];

  return filePath ? { filePath, content: unescapeText(raw) } : undefined;
}

/** File writes in a native (`<|tool_call_start|>`) block. */
export function readNativeCallBlock(block: string): PrintedFileWrite[] {
  const strict = readWriteCalls(block);

  if (strict.length > 0) {
    return strict;
  }

  const loose = readLooseWriteCall(block);

  return loose ? [loose] : [];
}

const WRITE_FUNCTIONS = new Set(['file', 'write', 'write_file', 'writefile']);
const PATH_KEYS = ['filepath', 'file_path', 'path'];
const CONTENT_KEYS = ['body', 'content', 'code'];

function firstOf<T>(lookup: (key: string) => T | undefined, keys: readonly string[]): T | undefined {
  for (const key of keys) {
    const value = lookup(key);

    if (value !== undefined) {
      return value;
    }
  }

  return undefined;
}

function toWrite(path: unknown, content: unknown): PrintedFileWrite[] {
  if (typeof path !== 'string' || path === '' || typeof content !== 'string') {
    return [];
  }

  const filePath = projectWritePath(path);

  return filePath ? [{ filePath, content }] : [];
}

/**
 * JSON arguments: `{...}</function>` right after the function tag. Undefined
 * when there are none or they lack a string path and content (so parameters
 * are tried next); an empty list when the JSON is broken or the path refused.
 */
function readJsonArguments(body: string): PrintedFileWrite[] | undefined {
  const json = /^\s*(\{[\s\S]*\})\s*<\/function\s*>/.exec(body);

  if (!json) {
    return undefined;
  }

  let args: Record<string, unknown>;

  try {
    args = JSON.parse(json[1]) as Record<string, unknown>;
  } catch {
    return [];
  }

  if (args === null || typeof args !== 'object') {
    return [];
  }

  const path = firstOf((key) => args[key], ['filePath', 'file_path', 'path']);
  const content = firstOf((key) => args[key], CONTENT_KEYS);

  return typeof path === 'string' && typeof content === 'string' ? toWrite(path, content) : undefined;
}

/** `<parameter=key>value</parameter>` pairs; keys lower-cased, one wrapping newline trimmed from each value. */
function readParameters(body: string): Map<string, string> {
  const pattern = /<parameter\s*=\s*([^>\s]+)\s*>([\s\S]*?)(?=<parameter\s*=|<\/function\s*>|$)/gi;
  const closingTag = /<\/parameter\s*>\s*$/i;
  const wrappingNewline = /^\r?\n|\r?\n$/g;

  return new Map(
    Array.from(body.matchAll(pattern), ([, key, raw]): [string, string] => [
      key.toLowerCase(),
      raw.replace(closingTag, '').replace(wrappingNewline, ''),
    ]),
  );
}

/** File writes in an xml (`<tool_call>`) block. */
export function readXmlCallBlock(block: string): PrintedFileWrite[] {
  const tag = /<function\s*=\s*([^>\s]+)\s*>/i.exec(block);

  if (!tag) {
    return [];
  }

  const body = block.slice(tag.index + tag[0].length);

  // JSON arguments with a path and content are read whatever the function is called.
  const fromJson = readJsonArguments(body);

  if (fromJson !== undefined) {
    return fromJson;
  }

  if (!WRITE_FUNCTIONS.has(tag[1].toLowerCase())) {
    return [];
  }

  const parameters = readParameters(body);

  return toWrite(
    firstOf((key) => parameters.get(key), PATH_KEYS),
    firstOf((key) => parameters.get(key), CONTENT_KEYS),
  );
}
