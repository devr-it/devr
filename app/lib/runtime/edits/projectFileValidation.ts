/*
 * Checks applied to generated source before it is written into the project.
 * Prettier is used purely as a parser here: its formatted text is thrown away,
 * so the saved file is byte-for-byte what the model sent (or a single targeted
 * repair of it).
 */

const SCRIPT_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const TYPED_FILE = /\.(?:[cm]?ts|tsx)$/i;
const TSX_FILE = /\.tsx$/i;

const JSX_GT_HINT = "Did you mean `{'>'}` or `&gt;`?";

/** `{[...] as const}.map((item) =>` — the cast closed its JSX brace before `.map` was reached. */
const EARLY_CLOSED_MAP =
  /^([ \t]*\{)(\[[^\r\n]*\][ \t]+as[ \t]+const)\}(\.map\([ \t]*(?:\r?\n[ \t]*)?\([^()\r\n]*\)[ \t]*=>)$/;

/** One physical line holding an import followed straight away by another statement. */
const ONE_LINE_MODULE =
  /^\s*import[ \t].*?[ \t]from[ \t]+['"][^'"]+['"][ \t]+(?:import|export|type|interface|const|let|function|class)\b/;

const ADVICE = {
  mapBrace: 'The array and its .map() belong in one pair of braces: {([... ] as const).map(item => ...)}.',
  oneLine:
    'The whole file came as one line, so its statements run into each other. Send it again in full with every import and declaration on a line of its own. If it is too long for one reply, divide it into several modules that each work by themselves.',
  general: 'Correct the code and send it again, line breaks included.',
};

type ParserPosition = { line: number; column: number };

/** SHA-256 hex of the exact text, so edits can be guarded without echoing the whole file back. */
export async function getFileRevision(content: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)));

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function makeSyntaxCheck(filePath: string) {
  const typed = TYPED_FILE.test(filePath);

  const [standalone, language, estree] = await Promise.all([
    import('prettier/standalone'),
    typed ? import('prettier/plugins/typescript') : import('prettier/plugins/babel'),
    import('prettier/plugins/estree'),
  ]);
  const options = {
    filepath: filePath,
    parser: typed ? 'typescript' : 'babel',
    plugins: [language.default, estree.default],
  };

  return async (source: string) => {
    await standalone.format(source, options);
  };
}

async function inspectSource(check: (source: string) => Promise<void>, source: string) {
  try {
    await check(source);
    return { ok: true } as const;
  } catch (failure) {
    return { ok: false, failure } as const;
  }
}

/** Source that parses, and what had to be repaired for that. */
type CheckedSource = { content: string; sourceRepair?: string };

/**
 * Throws (file not saved) when a script file does not parse. With `repairJsxMap`,
 * a `.tsx` file whose only problem is an early-closed `{[...] as const}.map(`
 * is returned repaired, provided the repaired file parses as a whole.
 */
export async function checkProjectSource(
  filePath: string,
  content: string,
  options: { repairJsxMap?: boolean } = {},
): Promise<CheckedSource> {
  if (!SCRIPT_FILE.test(filePath)) {
    return { content };
  }

  const check = await makeSyntaxCheck(filePath);

  const original = await inspectSource(check, content);

  if (original.ok) {
    return { content };
  }

  const { failure } = original;
  const repaired = TSX_FILE.test(filePath) ? moveMapInsideJsxBrace(content, failure) : undefined;

  if (repaired !== undefined && options.repairJsxMap && (await inspectSource(check, repaired)).ok) {
    return {
      content: repaired,
      sourceRepair: 'Moved the array and its .map() together into one JSX expression.',
    };
  }

  const firstLine = failure instanceof Error ? failure.message.split('\n')[0].slice(0, 300) : 'Invalid syntax';

  let advice = ADVICE.general;

  if (repaired !== undefined) {
    advice = ADVICE.mapBrace;
  } else if (!/[\r\n]/.test(content.trim()) && ONE_LINE_MODULE.test(content)) {
    advice = ADVICE.oneLine;
  }

  throw new Error(`Syntax check failed for ${filePath}: ${firstLine}. File was not saved. ${advice}`);
}

/** Rewrites `{[...] as const}.map((x) =>` to `{([...] as const).map((x) =>` at the parser's error position. */
function moveMapInsideJsxBrace(content: string, failure: unknown): string | undefined {
  if (!(failure instanceof SyntaxError) || !failure.message.includes(JSX_GT_HINT)) {
    return undefined;
  }

  const at = (failure as { loc?: { start?: ParserPosition } }).loc?.start;

  if (!at) {
    return undefined;
  }

  // Split after each newline so the original line endings survive the rejoin.
  const rows = content.split(/(?<=\n)/);
  const errorRow = at.line - 1;
  const row = rows[errorRow];

  if (row === undefined || row.charAt(at.column - 1) !== '>') {
    return undefined;
  }

  const head = row.slice(0, at.column);
  const tail = row.slice(at.column);
  const sameRow = head.trimStart().startsWith('{[');
  const firstRow = sameRow ? errorRow : errorRow - 1;
  const parts = EARLY_CLOSED_MAP.exec(sameRow ? head : (rows[firstRow] ?? '') + head);

  if (!parts) {
    return undefined;
  }

  const [, brace, castArray, mapCall] = parts;
  rows.splice(firstRow, errorRow - firstRow + 1, `${brace}(${castArray})${mapCall}${tail}`);

  return rows.join('');
}
