import { ARTIFACT_TAG, fileArtifactMarkup, scanLiteral, shellArtifactMarkup } from './devr-markup';
import { WORK_DIR } from '~/utils/constants';

/*
 * Some models answer with plain Markdown code blocks instead of Devr artifacts.
 * This stage rewrites the blocks that clearly name a file, and blocks of shell
 * commands, into artifact markup before the message reaches the streaming
 * parser.
 *
 * It works on the growing message the same way the parser does: the text it
 * has committed never changes, so its output is always an extension of what it
 * returned before. A block that may still be rewritten is held back until its
 * closing fence arrives (or the message is final), and every decision only
 * looks at text before the point being decided.
 *
 * Inference stops at the first real artifact in a message: a model that writes
 * artifacts uses code blocks for illustration.
 */

const FENCE = '```';
const ARTIFACT_OPEN = `<${ARTIFACT_TAG}`;

const SHELL_LANGUAGES = new Set(['bash', 'sh', 'shell', 'zsh', 'fish', 'powershell', 'ps1']);

/** First segments that mark scratch or sample output rather than project files. */
const SCRATCH_DIRECTORIES = new Set(['tmp', 'temp', 'test', 'example', 'output', 'result', 'response']);

const PATH = String.raw`[\w./-]+\.[A-Za-z]\w*`;

/** A line that ends by naming a file, e.g. `src/App.tsx:` or ``Create a new file called `config.ts`:`` */
const CONTEXT_LINE = new RegExp(
  String.raw`^(?:.*?\b(?:create|update|modify|edit|write|add|generate|here[’']?s|here\s+is|file:?|in|for|to)\s+(?:(?:a|an|the|new|file|called|named)\s+)*)?[\x60'"]?(${PATH})[\x60'"]?\s*:?$`,
  'i',
);

/** A first line such as `// filename: utils/helper.js` or `<!-- file: index.html -->`. */
const COMMENT_LINE = new RegExp(String.raw`^\s*(?:\/\/|#|<!--|\/\*|--)\s*(?:file(?:name)?|path)\s*:?\s*(${PATH})`, 'i');

/** Lines that make a shell block a script to keep rather than commands to run. */
const SCRIPT_LINES = [
  /^function\s/,
  /^[A-Za-z_]\w*\s*\(\s*\)/,
  /^(?:if|for|while|until|case|select|then|do|done|fi|esac|elif|else)\b/,
  /^[A-Za-z_]\w*=/,
  /^(?:local|declare|readonly|source)\s/,
  /^\.\s/,
  /^(?:exit|return)\s+\d/,
  /<</,
  /"""|'''/,
  /^[{}]/,
];

const COMMAND_WORD = /^(?:\.{0,2}\/)?[A-Za-z][\w./-]*$/;

interface OpenFence {
  start: number;
  bodyStart: number;

  /** Where the block's content starts: after a filename comment, if there is one. */
  contentStart: number;
  language: string;
  commentPath?: string;
  contextPath?: string;

  /** Held fences may become artifacts; the others are ordinary code shown as it streams. */
  held: boolean;

  /** No closing fence starts before this offset. */
  scanFrom: number;
}

export interface CodeFenceState {
  consumed: number;
  output: string;
  fence?: OpenFence;

  /** Set once the message contains a real artifact. */
  passThrough: boolean;
}

export function createCodeFenceState(): CodeFenceState {
  return { consumed: 0, output: '', passThrough: false };
}

/**
 * Advances `state` over `input` (the whole message so far) and returns the
 * rewritten message so far. With `final`, nothing more will arrive, so anything
 * held back is released as it was written.
 */
export function rewriteCodeFences(state: CodeFenceState, input: string, final: boolean): string {
  while (state.consumed < input.length) {
    let progressed: boolean;

    if (state.passThrough) {
      progressed = commitTo(state, input, input.length);
    } else if (!state.fence) {
      progressed = readText(state, input, final);
    } else if (state.fence.held) {
      progressed = readHeldFence(state, input, final);
    } else {
      progressed = readShownFence(state, input, final);
    }

    if (!progressed) {
      break;
    }
  }

  return state.output;
}

function commitTo(state: CodeFenceState, input: string, end: number): boolean {
  if (end <= state.consumed) {
    return false;
  }

  state.output += input.slice(state.consumed, end);
  state.consumed = end;

  return true;
}

function nextLineStart(input: string, position: number): number {
  const lineBreak = input.indexOf('\n', position);
  return lineBreak === -1 ? -1 : lineBreak + 1;
}

function lineStartAtOrAfter(input: string, position: number): number {
  return position === 0 || input[position - 1] === '\n' ? position : nextLineStart(input, position);
}

type FenceSearch = { kind: 'fence'; at: number } | { kind: 'pending'; at: number } | { kind: 'none'; resume: number };

/** Finds the next line, from line start `from`, that begins with a fence. */
function findFenceLine(input: string, from: number): FenceSearch {
  let line = from;
  let last = from;

  while (line !== -1 && line < input.length) {
    const scan = scanLiteral(input, line, FENCE);

    if (scan === 'match') {
      return { kind: 'fence', at: line };
    }

    if (scan === 'pending') {
      return { kind: 'pending', at: line };
    }

    last = line;
    line = nextLineStart(input, line);
  }

  return { kind: 'none', resume: line === -1 ? last : input.length };
}

/* ------------------------------------------------------------- outside */

function readText(state: CodeFenceState, input: string, final: boolean): boolean {
  const from = state.consumed;
  const lineStart = lineStartAtOrAfter(input, from);
  const search: FenceSearch = lineStart === -1 ? { kind: 'none', resume: from } : findFenceLine(input, lineStart);
  const stop = search.kind === 'none' ? input.length : search.at;

  const artifact = input.indexOf(ARTIFACT_OPEN, Math.max(0, from - ARTIFACT_OPEN.length));

  if (artifact !== -1 && artifact < stop) {
    state.passThrough = true;
    return commitTo(state, input, input.length);
  }

  if (search.kind === 'pending') {
    return commitTo(state, input, final ? input.length : search.at);
  }

  const committed = commitTo(state, input, stop);

  return search.kind === 'fence' ? openFence(state, input, search.at, final) || committed : committed;
}

function openFence(state: CodeFenceState, input: string, start: number, final: boolean): boolean {
  const openingEnd = input.indexOf('\n', start);

  if (openingEnd === -1) {
    return final && showRest(state, input, start);
  }

  const language = /^[\w+#-]*/.exec(input.slice(start + FENCE.length, openingEnd).trim())![0].toLowerCase();
  const bodyStart = openingEnd + 1;

  let contentStart = bodyStart;
  let commentPath: string | undefined;

  if (scanLiteral(input, bodyStart, FENCE) === 'none') {
    const firstLineEnd = input.indexOf('\n', bodyStart);

    if (firstLineEnd === -1) {
      return final && showRest(state, input, start);
    }

    const named = COMMENT_LINE.exec(input.slice(bodyStart, firstLineEnd));
    commentPath = named ? toProjectPath(named[1]) : undefined;

    if (commentPath) {
      contentStart = firstLineEnd + 1;
    }
  } else if (input.length - bodyStart < FENCE.length && !final) {
    return false;
  }

  const contextPath = commentPath ? undefined : pathFromContext(input, start);
  const held = commentPath !== undefined || contextPath !== undefined || SHELL_LANGUAGES.has(language);

  state.fence = { start, bodyStart, contentStart, language, commentPath, contextPath, held, scanFrom: bodyStart };

  if (!held) {
    commitTo(state, input, bodyStart);
  }

  return true;
}

/** Gives up on inference for the rest of a final message that ended inside a fence. */
function showRest(state: CodeFenceState, input: string, start: number): boolean {
  state.fence = { start, bodyStart: input.length, contentStart: input.length, language: '', held: false, scanFrom: 0 };
  commitTo(state, input, input.length);

  return true;
}

/* -------------------------------------------------------------- inside */

function readShownFence(state: CodeFenceState, input: string, final: boolean): boolean {
  const lineStart = lineStartAtOrAfter(input, state.consumed);

  if (lineStart === -1) {
    return commitTo(state, input, input.length);
  }

  const search = findFenceLine(input, lineStart);

  if (search.kind === 'fence') {
    commitTo(state, input, search.at + FENCE.length);
    state.fence = undefined;

    return true;
  }

  return commitTo(state, input, search.kind === 'pending' && !final ? search.at : input.length);
}

function readHeldFence(state: CodeFenceState, input: string, final: boolean): boolean {
  const fence = state.fence!;
  const search = findFenceLine(input, fence.scanFrom);

  if (search.kind !== 'fence') {
    fence.scanFrom = search.kind === 'pending' ? search.at : search.resume;

    if (!final) {
      return false;
    }

    fence.held = false;

    return commitTo(state, input, input.length);
  }

  const end = search.at + FENCE.length;
  const body = input.slice(fence.contentStart, Math.max(fence.contentStart, search.at - 1));
  const replacement = blockAsArtifact(fence, body);

  state.output += replacement ?? input.slice(fence.start, end);
  state.consumed = end;
  state.fence = undefined;

  return true;
}

function blockAsArtifact(fence: OpenFence, body: string): string | undefined {
  if (fence.commentPath && body.trim()) {
    return fileArtifactMarkup(fence.commentPath, body);
  }

  if (SHELL_LANGUAGES.has(fence.language) && isCommandBlock(body)) {
    return shellArtifactMarkup(body.trim());
  }

  if (fence.contextPath && body.trim()) {
    return fileArtifactMarkup(fence.contextPath, body);
  }

  return undefined;
}

/* ----------------------------------------------------------- heuristics */

/** The project path named by the last non-blank line before a fence, if it names one. */
function pathFromContext(input: string, fenceStart: number): string | undefined {
  const before = input.slice(Math.max(0, fenceStart - 400), fenceStart).trimEnd();

  const line = before
    .slice(before.lastIndexOf('\n') + 1)
    .replace(/^\s*#+\s*/, '')
    .replace(/\*\*/g, '')
    .trim();

  const match = CONTEXT_LINE.exec(line);

  return match ? toProjectPath(match[1]) : undefined;
}

/**
 * Maps a path a model mentioned to a file in the project directory, or
 * `undefined` when it is not a plausible project file.
 */
export function toProjectPath(mentioned: string): string | undefined {
  let path = mentioned.replace(/[`'"]/g, '').trim().replace(/\\/g, '/');

  if (path.startsWith(`${WORK_DIR}/`)) {
    path = path.slice(WORK_DIR.length + 1);
  }

  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  const name = segments.at(-1);

  if (!name || segments.some((segment) => segment === '..' || !/^[\w.-]+$/.test(segment))) {
    return undefined;
  }

  const isScratch =
    (segments.length > 1 && SCRATCH_DIRECTORIES.has(segments[0].toLowerCase())) ||
    /\.(?:tmp|temp|bak|backup|old|orig)$/i.test(name) ||
    /^code_\d+\.(?:sh|bash|zsh)$/i.test(name) ||
    /^(?:untitled|new|demo|sample)\d*\./i.test(name);

  if (isScratch || !/\.[A-Za-z]\w*$/.test(name)) {
    return undefined;
  }

  return `${WORK_DIR}/${segments.join('/')}`;
}

/** Whether a shell block is a list of commands to run (as opposed to a script to save). */
export function isCommandBlock(body: string): boolean {
  const lines = body
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.some((line) => line.startsWith('#!'))) {
    return false;
  }

  const commands = lines.filter((line) => !line.startsWith('#'));

  return commands.length > 0 && commands.every(isCommandLine);
}

function isCommandLine(line: string): boolean {
  if (SCRIPT_LINES.some((pattern) => pattern.test(line))) {
    return false;
  }

  const command = line.replace(/^(?:(?:sudo|time|nohup|watch)\s+)+/, '').replace(/^env\s+(?:\w+=\S*\s+)*/, '');

  return COMMAND_WORD.test(command.split(/\s+/)[0]);
}
