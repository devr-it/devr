/*
 * Decisions made while importing a ZIP archive, kept free of JSZip so they
 * can be tested on their own.
 */

/** How many leading bytes are inspected when telling text from binary. */
const SNIFF_BYTES = 8192;

/** Control characters that still occur in ordinary text: tab, newlines, form feed, escape. */
const TEXT_CONTROL_BYTES = new Set([0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1b]);

/** True when the bytes contain NUL or another control character text files do not use. */
export function looksBinary(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, SNIFF_BYTES);

  for (let index = 0; index < end; index++) {
    const byte = bytes[index];

    if (byte < 0x20 && !TEXT_CONTROL_BYTES.has(byte)) {
      return true;
    }
  }

  return false;
}

/** Folders that never belong to the project, wherever they appear in the archive. */
const NEVER_IMPORTED_FOLDERS = new Set(['__MACOSX', 'node_modules', '.git']);

/**
 * True for archive clutter: macOS resource forks (`__MACOSX/`, `._name`) and
 * dependency or Git folders at any depth.
 */
export function isArchiveClutter(entryPath: string): boolean {
  const segments = entryPath.split('/');
  const name = segments.at(-1) ?? '';

  return name.startsWith('._') || segments.some((segment) => NEVER_IMPORTED_FOLDERS.has(segment));
}

/**
 * The single top-level folder every entry sits in (`"my-app/"`), as archives
 * made by Finder, GitHub and most zip tools wrap the project in one; '' when
 * the entries do not share one.
 */
export function sharedRootFolder(entryPaths: string[]): string {
  if (entryPaths.length === 0) {
    return '';
  }

  const first = entryPaths[0];
  const slash = first.indexOf('/');

  if (slash <= 0) {
    return '';
  }

  const folder = first.slice(0, slash + 1);

  return entryPaths.every((entryPath) => entryPath.startsWith(folder) && entryPath.length > folder.length)
    ? folder
    : '';
}

const EXPO_CONFIG_FILES = new Set(['app.json', 'app.config.js', 'app.config.ts']);

interface TextEntry {
  path: string;
  content: string;
}

function readJson(text: string): Record<string, any> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

/** True for an Expo / React Native project, which cannot run in the browser or a sandbox preview. */
export function isExpoProject(files: TextEntry[]): boolean {
  return files.some((file) => {
    if (EXPO_CONFIG_FILES.has(file.path)) {
      return true;
    }

    if (file.path !== 'package.json') {
      return false;
    }

    const manifest = readJson(file.content);

    return Boolean(manifest?.dependencies?.expo || manifest?.devDependencies?.expo);
  });
}

/** Note left in place of the scripts of an Expo project's package.json. */
export const EXPO_SCRIPTS_NOTE = 'On your own machine: npx expo start';

/**
 * The package.json text with every script replaced by a note, so nothing in
 * an Expo project gets started; the text unchanged when it is not JSON.
 */
export function withoutRunnableScripts(packageJson: string): string {
  const manifest = readJson(packageJson);

  if (!manifest) {
    return packageJson;
  }

  return JSON.stringify({ ...manifest, scripts: { _note: EXPO_SCRIPTS_NOTE } }, null, 2);
}

/** "\n\nSkipped 2 binary files:\n- a.png\n- b.ico", or '' when nothing was skipped. */
export function skippedBinaryNote(paths: string[]): string {
  if (paths.length === 0) {
    return '';
  }

  const noun = paths.length === 1 ? 'file' : 'files';

  return `\n\nSkipped ${paths.length} binary ${noun}:\n${paths.map((entryPath) => `- ${entryPath}`).join('\n')}`;
}

/**
 * The `filePath="…"` attribute for an action writing `filePath`.
 *
 * The Devr markup parser (lib/runtime/transcript/devr-markup.ts) reads double-quoted,
 * single-quoted and bare values and does not decode entities, while `<`, `>`
 * and `&` inside a quoted value are already safe. So the value is written
 * as is in double quotes, or in single quotes when it holds a double quote;
 * only a name holding both quote kinds has its double quotes written as
 * `&quot;` (the tag stays intact, though the file is then named with that
 * text).
 */
export function filePathAttribute(filePath: string): string {
  if (!filePath.includes('"')) {
    return `filePath="${filePath}"`;
  }

  if (!filePath.includes("'")) {
    return `filePath='${filePath}'`;
  }

  return `filePath="${filePath.replaceAll('"', '&quot;')}"`;
}
