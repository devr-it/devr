import { z } from 'zod';

/*
 * Pure pieces of the in-browser ripgrep search: the command line, and reading
 * ripgrep's `--json` output back into matches. The WASI wiring lives in
 * ripgrep.ts.
 */

/** The preopened directory the project is mounted as inside the WASI sandbox. */
export const SANDBOX_ROOT = 'project';

/** Files above this size are skipped by ripgrep itself. */
export const MAX_SEARCHED_FILE_BYTES = 512 * 1024;

/** Longest line text kept per match. */
const MAX_LINE_CHARS = 1000;

/** Paths never worth searching (dependencies, build output, lock files). */
const EXCLUDED_GLOBS = ['!**/node_modules/**', '!**/package-lock.json', '!**/dist/**', '!**/*.lock'];

export function ripgrepArguments(options: { query: string; path: string; caseInsensitive: boolean }): string[] {
  const target = options.path === '.' ? '' : options.path;

  return [
    'rg',
    '--json',
    '--fixed-strings',
    ...EXCLUDED_GLOBS.flatMap((glob) => ['--glob', glob]),
    '--max-columns',
    '400',
    '--max-columns-preview',
    '--max-filesize',
    String(MAX_SEARCHED_FILE_BYTES),
    ...(options.caseInsensitive ? ['--ignore-case'] : []),

    // Everything after "--" is a pattern or a path, never an option.
    '--',
    options.query,
    `${SANDBOX_ROOT}/${target}`,
  ];
}

/** UTF-8 width of one code point. */
function utf8Width(codePoint: number): number {
  if (codePoint < 0x80) {
    return 1;
  }

  if (codePoint < 0x800) {
    return 2;
  }

  return codePoint < 0x10000 ? 3 : 4;
}

/** UTF-16 index in `text` of the character at UTF-8 byte `offset` (ripgrep reports byte offsets). */
export function utf16IndexOfByte(text: string, offset: number): number {
  let byteCursor = 0;
  let unitCursor = 0;

  for (const symbol of text) {
    if (byteCursor >= offset) {
      return unitCursor;
    }

    byteCursor += utf8Width(symbol.codePointAt(0) ?? 0);
    unitCursor += symbol.length;
  }

  return unitCursor;
}

export interface RipgrepHit {
  path: string;
  line?: number;
  text: string;
  matchCharStart: number;
  matchCharEnd: number;
  matches: string[];
}

/* Only the parts of ripgrep's "match" event that a hit needs; other events fail the type check. */
const textField = z.object({ text: z.string().optional() }).optional();

const matchEvent = z.object({
  type: z.literal('match'),
  data: z.object({
    path: textField,
    lines: textField,
    line_number: z.number().nullish(),
    submatches: z
      .array(z.object({ start: z.number().optional(), end: z.number().optional(), match: textField }))
      .optional(),
  }),
});

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** One `--json` output line as a hit, or undefined for anything that is not a match event. */
export function hitFromLine(line: string): RipgrepHit | undefined {
  const event = matchEvent.safeParse(parseJson(line));
  const found = event.success ? event.data.data : undefined;
  const location = found?.path?.text;

  if (!found || !location) {
    return undefined;
  }

  const fullLine = found.lines?.text ?? '';
  const spans = found.submatches ?? [];
  const lead = spans.at(0);
  const matched: string[] = [];

  for (const span of spans) {
    if (span.match?.text) {
      matched.push(span.match.text);
    }
  }

  return {
    path: location.slice(location.startsWith(`${SANDBOX_ROOT}/`) ? SANDBOX_ROOT.length + 1 : 0).replace(/^\.\//, ''),
    line: found.line_number ?? undefined,
    text: fullLine.slice(0, MAX_LINE_CHARS),
    matchCharStart: utf16IndexOfByte(fullLine, lead?.start ?? 0),
    matchCharEnd: utf16IndexOfByte(fullLine, lead?.end ?? 0),
    matches: matched,
  };
}

/**
 * Splits streamed output into whole lines. Ripgrep's output arrives in
 * chunks that need not end on a line break, so the unfinished tail is kept
 * until the next chunk completes it, or until `end`.
 */
export class LineCollector {
  private _tail = '';

  /** Adds a chunk and returns the non-empty lines it completed. */
  push(chunk: string): string[] {
    const pieces = (this._tail + chunk).split('\n');
    this._tail = pieces.pop() ?? '';

    return pieces.filter((line) => line !== '');
  }

  /** The last line when the output did not end with a line break. */
  end(): string[] {
    const rest = this._tail;
    this._tail = '';

    return rest === '' ? [] : [rest];
  }
}
