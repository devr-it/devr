import type { UIMessage } from 'ai';
import type { AppCategory } from './brief';
import { redactSecrets } from './security-scan';
import { createMessage } from '~/lib/common/messages/conversation';
import { createCommandsMessage, detectProjectCommands, escapeDevrTags } from '~/utils/projectCommands';

/*
 * Pure helpers for the ways apps spread: remixing (a copy of an app's code,
 * never its data or secrets), share links and their Open Graph card. The
 * database side is app/lib/.server/team/sharing.ts.
 */

/* ---------- remix: what gets copied ---------- */

export interface RemixFile {
  path: string;
  content: string;
}

const WORK_DIR = '/home/project';

/** Folders that are build output, installed packages or local state, never source. */
const SKIPPED_FOLDERS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  '.cache',
  '.turbo',
  '.vercel',
  '.netlify',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'uploads',
]);

/** Files that hold keys or credentials. */
const SECRET_FILE =
  /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore|crt)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|\.npmrc|\.pypirc|\.netrc|\.htpasswd|credentials(?:\.json)?|service[-_]?account.*\.json|secrets?(?:\..+)?\.(?:json|ya?ml|toml)|\.secrets?)$/i;

/** Files that hold an app's data rather than its code. */
const DATA_FILE = /\.(?:sqlite3?|db|db-journal|db-wal|db-shm|dump|bak|log)$/i;

/** Why a path is left out of a remix, or null when it is copied. */
export function remixSkipReason(path: string): 'folder' | 'secret' | 'data' | null {
  const parts = path.split('/').filter(Boolean);
  const name = parts.at(-1) ?? '';

  if (parts.slice(0, -1).some((part) => SKIPPED_FOLDERS.has(part))) {
    return 'folder';
  }

  // .env.example is a template people need; its values are still scrubbed below.
  if (SECRET_FILE.test(name) && !/^\.env\.(?:example|sample|template)$/i.test(name)) {
    return 'secret';
  }

  if (DATA_FILE.test(name)) {
    return 'data';
  }

  return null;
}

export interface RemixSelection {
  files: RemixFile[];
  skipped: { secret: number; data: number; binary: number };

  /** Secrets found inside copied files and replaced with a placeholder. */
  redacted: number;
}

/**
 * The code to copy from a project's saved files (a snapshot's FileMap or plain
 * path → text pairs): source only, with secret files, data files, build output
 * and binaries left out, and any key found inside a file replaced.
 */
export function selectRemixFiles(
  files: Record<string, { type?: string; content?: unknown; isBinary?: boolean } | undefined>,
): RemixSelection {
  const selection: RemixSelection = { files: [], skipped: { secret: 0, data: 0, binary: 0 }, redacted: 0 };

  for (const [rawPath, entry] of Object.entries(files)) {
    if (!entry || (entry.type && entry.type !== 'file') || typeof entry.content !== 'string') {
      continue;
    }

    const path = rawPath.startsWith(`${WORK_DIR}/`) ? rawPath.slice(WORK_DIR.length + 1) : rawPath.replace(/^\/+/, '');

    if (!path || path.split('/').some((part) => part === '..')) {
      continue;
    }

    if (entry.isBinary) {
      selection.skipped.binary++;
      continue;
    }

    const reason = remixSkipReason(path);

    if (reason === 'secret' || reason === 'data') {
      selection.skipped[reason]++;
      continue;
    }

    if (reason) {
      continue;
    }

    const { text, removed } = redactSecrets(entry.content);
    selection.redacted += removed;
    selection.files.push({ path, content: text });
  }

  selection.files.sort((a, b) => a.path.localeCompare(b.path));

  return selection;
}

/**
 * Files written by a chat's build steps, newest version of each, for projects
 * saved before snapshots existed.
 */
export function filesFromMessages(messages: unknown[]): Record<string, { type: 'file'; content: string }> {
  const fileAction = /<devrAction\s+[^>]*type="file"[^>]*filePath="([^"]+)"[^>]*>([\s\S]*?)<\/devrAction>/g;
  const latest: Record<string, { type: 'file'; content: string }> = {};

  // Later messages overwrite earlier ones, so each path ends with its newest body.
  messages.map(assistantText).forEach((text) => {
    for (const [, filePath, body] of text.matchAll(fileAction)) {
      latest[filePath] = { type: 'file', content: body.replace(/^\n/, '') };
    }
  });

  return latest;
}

/** The text of a stored assistant message in either the old (`content`) or new (`parts`) shape; '' for anything else. */
function assistantText(entry: unknown): string {
  if (!entry || typeof entry !== 'object') {
    return '';
  }

  const { role, content, parts } = entry as { role?: unknown; content?: unknown; parts?: unknown };

  if (role !== 'assistant') {
    return '';
  }

  if (typeof content === 'string' && content) {
    return content;
  }

  if (!Array.isArray(parts)) {
    return '';
  }

  return parts
    .map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text ?? '') : ''))
    .join('');
}

export interface RemixOrigin {
  appName: string;
  author: string | null;
  slug: string;
}

/** The opening of a remixed project: who it came from, then the copied files as one build step. */
export async function buildRemixMessages(files: RemixFile[], origin: RemixOrigin): Promise<UIMessage[]> {
  const by = origin.author ? ` by ${origin.author}` : '';

  const actions = files.map(
    (file) => `<devrAction type="file" filePath="${escapeAttribute(file.path)}">
${escapeDevrTags(file.content)}
</devrAction>`,
  );

  const intro = `This is your own copy of “${origin.appName}”${by}, made with Devr. It has the app’s code only: none of its data, users or secrets came along, so add your own keys under Secrets if it needs them. Describe what you want to change.`;

  const bundle = `<devrArtifact id="remix-files" title="Remixed from ${escapeAttribute(origin.appName)}" type="bundled">
${actions.join('\n\n')}
</devrArtifact>`;

  const opening = [
    createMessage({ role: 'user', text: `Remix “${origin.appName}”${by}` }),
    createMessage({ role: 'assistant', text: `${intro}\n\n${bundle}` }),
  ] as UIMessage[];

  // When the code has install/start commands, queue them as a follow-up step.
  const startStep = createCommandsMessage(await detectProjectCommands(files));

  if (!startStep) {
    return opening;
  }

  return [...opening, createMessage({ role: 'user', text: 'Set up the app and start it' }) as UIMessage, startStep];
}

function escapeAttribute(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** "Room booking (remix)", without stacking "(remix) (remix)". */
export function remixName(name: string) {
  return `${name.replace(/\s*\(remix(?: \d+)?\)$/i, '').trim() || 'App'} (remix)`.slice(0, 200);
}

/* ---------- an app's sharing settings ---------- */

export interface AppListing {
  slug: string;
  name: string;
  remixable: boolean;
  category: AppCategory;
  summary: string;

  /** What the brief says, shown as the placeholder when the owner wrote nothing. */
  briefSummary: string;
  shareToken: string | null;
  devUrl: string | null;
  hasDev: boolean;
  canManage: boolean;
  canShare: boolean;
}

/* ---------- share links ---------- */

/** A share token: 24 URL-safe random characters. */
export function newShareToken(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  // 64 symbols divide 256 evenly, so masking each byte keeps every symbol equally likely.
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => alphabet[byte & 63]).join('');
}

export function isShareToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{24}$/.test(value);
}

/* ---------- Open Graph card ---------- */

function escapeXml(value: string) {
  return value.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** Greedy word wrap to at most `lines` lines of `width` characters, with an ellipsis when cut. */
export function wrapText(text: string, width: number, lines: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const out: string[] = [];

  let current = '';

  for (const word of words) {
    const next = current ? `${current} ${word}` : word;

    if (next.length <= width) {
      current = next;
      continue;
    }

    if (current) {
      out.push(current);
    }

    current = word.length > width ? `${word.slice(0, width - 1)}…` : word;

    if (out.length === lines) {
      break;
    }
  }

  if (current && out.length < lines) {
    out.push(current);
  }

  const used = out.join(' ').length;

  if (out.length === lines && used < words.join(' ').length) {
    const last = out[lines - 1];
    out[lines - 1] = `${last.length >= width ? last.slice(0, width - 1) : last}…`;
  }

  return out.slice(0, lines);
}

const MARK_PATH = `<rect width="64" height="64" rx="15" fill="#111"/><g fill="#fff"><path fill-rule="evenodd" d="M32 22.5a14.5 14.5 0 1 0 0 29a14.5 14.5 0 1 0 0-29Zm0 7a7.5 7.5 0 1 1 0 15a7.5 7.5 0 1 1 0-15Z"/><rect x="39.5" y="12" width="7" height="39.5" rx="3.5"/><circle cx="19.5" cy="17.5" r="3.5" fill-opacity=".5"/></g>`;

/**
 * The 1200×630 share card: app name, one-line summary and the Devr mark.
 * Plain SVG with system fonts, so it renders anywhere without a font file
 * or a native image library (the Studio runs in a worker runtime).
 */
export function ogCardSvg({
  name,
  summary,
  label = 'Made with Devr',
}: {
  name: string;
  summary: string;
  label?: string;
}) {
  const title = wrapText(name || 'Untitled app', 22, 2);
  const lines = wrapText(summary || 'An app built and published with Devr.', 52, 2);
  const titleY = title.length === 1 ? 300 : 260;
  const font = `-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Helvetica, Arial, sans-serif`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#F2F2F4"/></linearGradient></defs>
<rect width="1200" height="630" fill="url(#bg)"/>
<rect x="40" y="40" width="1120" height="550" rx="36" fill="#FFFFFF" stroke="#E5E5EA" stroke-width="2"/>
<g transform="translate(96 96) scale(1.25)">${MARK_PATH}</g>
<text x="190" y="140" font-family="${font}" font-size="30" font-weight="600" fill="#3A3A3C">Devr</text>
${title
  .map(
    (line, index) =>
      `<text x="96" y="${titleY + index * 84}" font-family="${font}" font-size="76" font-weight="700" letter-spacing="-2" fill="#111111">${escapeXml(line)}</text>`,
  )
  .join('\n')}
${lines
  .map(
    (line, index) =>
      `<text x="96" y="${titleY + (title.length - 1) * 84 + 76 + index * 44}" font-family="${font}" font-size="34" fill="#636366">${escapeXml(line)}</text>`,
  )
  .join('\n')}
<rect x="96" y="500" width="${label.length * 15 + 48}" height="52" rx="26" fill="#111111"/>
<text x="120" y="534" font-family="${font}" font-size="24" font-weight="600" fill="#FFFFFF">${escapeXml(label)}</text>
</svg>`;
}
