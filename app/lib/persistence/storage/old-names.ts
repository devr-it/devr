/*
 * Projects made before Devr got its name carry the previous one in a few file
 * names and stamps. They are brought up to date when such a project is opened:
 *
 *   <old>.md              → devr.md (both present: the old text is added below)
 *   <old>-loc.ts          → devr-loc.ts, with the import in vite.config and tsconfig
 *   data-<old>-loc, -use  → data-devr-loc, data-devr-use in the code
 *   "<old>-…-app"         → "devr-…-app" in package.json and its lock file
 *
 * Nothing else in the project is touched. Running it again changes nothing.
 */
import { OLD_NAME } from '~/lib/common/old-name';
import { MEMORY_FILE } from '~/lib/team/project-memory';

interface FileLike {
  type: string;
  content?: string;
  isBinary?: boolean;
}

type Files = Record<string, FileLike | undefined>;

const ROOT = '/home/project/';
const CODE = /\.(?:[cm]?[jt]sx?|css|html|vue|svelte|astro)$/;
const STAMP = new RegExp(`data-${OLD_NAME}-(loc|use)\\b`, 'g');
const APP_NAME = new RegExp(`("name"\\s*:\\s*")${OLD_NAME}-((?:[a-z0-9._]+-)*app")`, 'g');
const LOC_MODULE = new RegExp(`\\b${OLD_NAME}-loc\\b`, 'g');
const LOC_NAME = new RegExp(`\\b${OLD_NAME}Loc\\b`, 'g');

const OLD_MEMORY = `${OLD_NAME}.md`;
const OLD_LOC = `${OLD_NAME}-loc.ts`;
const NEW_LOC = 'devr-loc.ts';

const isText = (entry: FileLike | undefined): entry is FileLike & { content: string } =>
  entry?.type === 'file' && !entry.isBinary && typeof entry.content === 'string';

/** Both notes in one text, without repeating one that already contains the other. */
function mergeNotes(current: string, old: string): string {
  if (!old.trim() || current.includes(old.trim())) {
    return current;
  }

  if (!current.trim() || old.includes(current.trim())) {
    return old;
  }

  return `${current.trimEnd()}\n\n${old.trimStart()}`;
}

/** The plugin's own text: its exported name changes only where the new one isn't taken. */
function renamePlugin(text: string): string {
  const moved = text.replace(LOC_MODULE, 'devr-loc');

  return /\bdevrLoc\b/.test(moved) ? moved : moved.replace(LOC_NAME, 'devrLoc');
}

/**
 * The project's files under today's names, and the paths that went away.
 * Returns the same object when there is nothing to change.
 */
export function renameOldFiles<T extends Files>(files: T): { files: T; removed: string[] } {
  const next: Files = { ...files };
  const removed: string[] = [];

  let changed = false;

  const set = (path: string, entry: FileLike & { content: string }, content: string) => {
    if (content !== entry.content || next[path] === undefined) {
      next[path] = { ...entry, content };
      changed = true;
    }
  };

  const drop = (path: string) => {
    delete next[path];
    removed.push(path);
    changed = true;
  };

  // Snapshots hold full paths; imported ones may hold paths relative to the project.
  for (const root of [ROOT, '']) {
    const oldMemory = next[root + OLD_MEMORY];
    const memory = next[root + MEMORY_FILE];

    if (isText(oldMemory) && (!memory || isText(memory))) {
      set(
        root + MEMORY_FILE,
        memory ?? oldMemory,
        memory ? mergeNotes(memory.content, oldMemory.content) : oldMemory.content,
      );
      drop(root + OLD_MEMORY);
    }

    const oldPlugin = next[root + OLD_LOC];
    const plugin = next[root + NEW_LOC];

    if (isText(oldPlugin)) {
      const content = renamePlugin(oldPlugin.content).replace(STAMP, 'data-devr-$1');

      if (!plugin) {
        set(root + NEW_LOC, oldPlugin, content);
        drop(root + OLD_LOC);
      } else if (isText(plugin) && plugin.content === content) {
        drop(root + OLD_LOC);
      }

      // Two different versions: the new one is used, and the old one stays for whoever changed it.
    }

    const usesPlugin = isText(next[root + NEW_LOC]);

    for (const [path, entry] of Object.entries(next)) {
      if (!path.startsWith(root) || (!root && path.startsWith('/')) || !isText(entry)) {
        continue;
      }

      const name = path.slice(root.length);

      if (name === OLD_LOC || name.split('/').includes('node_modules') || !entry.content.includes(OLD_NAME)) {
        continue;
      }

      let content = entry.content;

      if (usesPlugin && /^vite\.config\.[cm]?[jt]s$/.test(name)) {
        content = renamePlugin(content);
      } else if (usesPlugin && /^tsconfig(?:\.[\w-]+)?\.json$/.test(name)) {
        content = content.replace(LOC_MODULE, 'devr-loc');
      } else if (name === 'package.json' || name === 'package-lock.json') {
        content = content.replace(APP_NAME, '$1devr-$2');
      }

      if (CODE.test(name)) {
        content = content.replace(STAMP, 'data-devr-$1');
      }

      set(path, entry, content);
    }
  }

  return changed ? { files: next as T, removed } : { files, removed };
}
