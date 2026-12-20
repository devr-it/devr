import { diffLines } from 'diff';
import type { FileMap } from '~/lib/common/file-tree';
import type { FileHistory } from '~/types/actions';

/*
 * Pure data side of the workbench file tree. The store hands us a flat map of
 * absolute paths; the tree view wants an ordered list of rows (folders first,
 * then files, each group in natural name order, every subtree right below its
 * folder) and the subset of those rows that collapsed folders leave visible.
 */

export type TreeRowKind = 'file' | 'folder';

export interface TreeRow {
  kind: TreeRowKind;

  /** Last path segment, or "/" for the filesystem root. */
  name: string;

  /** Absolute path; unique, so it doubles as the React key. */
  fullPath: string;

  /** Indent level: 0 for the outermost row shown. */
  depth: number;
}

/** A string hides entries with exactly that name; a RegExp is tested against the full path. */
export type HiddenPattern = string | RegExp;

/** Build output folders and installed packages never belong in the tree. */
export const DEFAULT_HIDDEN_PATTERNS: readonly HiddenPattern[] = [/\/node_modules\//, /\/\.next/, /\/\.astro/];

/** Which folder to list from, whether to draw that folder's own row, and what to leave out. */
export type TreeOptions = Partial<{
  rootFolder: string;
  hideRoot: boolean;
  hidden: readonly HiddenPattern[];
}>;

interface Branch {
  kind: TreeRowKind;
  name: string;
  fullPath: string;
  children: Map<string, Branch>;
}

function trimTrailingSlash(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, '') : value;
}

function lastSegment(fullPath: string): string {
  return fullPath === '/' ? '/' : fullPath.slice(fullPath.lastIndexOf('/') + 1);
}

/** True when `candidate` is `root` itself or sits somewhere below it. */
export function isWithin(root: string, candidate: string): boolean {
  if (root === '/') {
    return candidate.startsWith('/');
  }

  return candidate === root || candidate.startsWith(`${root}/`);
}

/**
 * Whether one entry should be left out. Folders are also tested with a trailing
 * slash so a pattern like /\/node_modules\// hides the folder row itself, not
 * only what is inside it.
 */
export function isHiddenEntry(
  fullPath: string,
  kind: TreeRowKind,
  patterns: readonly HiddenPattern[] = DEFAULT_HIDDEN_PATTERNS,
): boolean {
  const name = lastSegment(fullPath);

  return patterns.some((pattern) => {
    if (typeof pattern === 'string') {
      return pattern === name;
    }

    pattern.lastIndex = 0;

    if (pattern.test(fullPath)) {
      return true;
    }

    pattern.lastIndex = 0;

    return kind === 'folder' && pattern.test(`${fullPath}/`);
  });
}

/** Folders first, then natural, case-insensitive name order ("file2" before "file10"). */
const KIND_RANK: Record<TreeRowKind, number> = { folder: 0, file: 1 };
const naturalNames = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function compareEntries(a: Pick<TreeRow, 'kind' | 'name'>, b: Pick<TreeRow, 'kind' | 'name'>): number {
  return KIND_RANK[a.kind] - KIND_RANK[b.kind] || naturalNames.compare(a.name, b.name);
}

function newBranch(kind: TreeRowKind, fullPath: string): Branch {
  return { kind, name: lastSegment(fullPath), fullPath, children: new Map() };
}

function buildBranches(files: FileMap, root: string, hidden: readonly HiddenPattern[]): Branch {
  const top = newBranch('folder', root);

  for (const [rawPath, dirent] of Object.entries(files)) {
    if (!dirent) {
      continue;
    }

    const entryPath = trimTrailingSlash(rawPath);

    if (entryPath === root || !isWithin(root, entryPath)) {
      continue;
    }

    const relative = root === '/' ? entryPath.slice(1) : entryPath.slice(root.length + 1);
    const segments = relative.split('/').filter(Boolean);

    // Resolve every step first so a hidden entry adds nothing, not even its parent folders.
    let walked = root === '/' ? '' : root;

    const steps = segments.map((segment, index) => {
      walked = `${walked}/${segment}`;

      const kind: TreeRowKind = index === segments.length - 1 && dirent.type === 'file' ? 'file' : 'folder';

      return { fullPath: walked, kind };
    });

    if (steps.some((step) => isHiddenEntry(step.fullPath, step.kind, hidden))) {
      continue;
    }

    let parent = top;

    for (const step of steps) {
      let child = parent.children.get(step.fullPath);

      if (!child) {
        child = newBranch(step.kind, step.fullPath);
        parent.children.set(step.fullPath, child);
      } else if (step.kind === 'file') {
        child.kind = 'file';
      }

      parent = child;
    }
  }

  return top;
}

/** Depth-first rows for everything under `branch`, sorted at every level. */
function flatten(branch: Branch, depth: number): TreeRow[] {
  return [...branch.children.values()].sort(compareEntries).flatMap((node) => {
    const row: TreeRow = { kind: node.kind, name: node.name, fullPath: node.fullPath, depth };
    return node.kind === 'file' ? [row] : [row, ...flatten(node, depth + 1)];
  });
}

/** Turn the store's flat path map into ordered tree rows below `rootFolder`. */
export function buildTreeRows(files: FileMap, options: TreeOptions = {}): TreeRow[] {
  const root = trimTrailingSlash(options.rootFolder || '/');
  const hidden = options.hidden ?? DEFAULT_HIDDEN_PATTERNS;
  const top = buildBranches(files, root, hidden);

  if (options.hideRoot) {
    return flatten(top, 0);
  }

  return [{ kind: 'folder', name: top.name, fullPath: top.fullPath, depth: 0 }, ...flatten(top, 1)];
}

/** Rows left on screen once everything inside a collapsed folder is skipped. */
export function visibleTreeRows(rows: readonly TreeRow[], collapsed: ReadonlySet<string>): TreeRow[] {
  const shown: TreeRow[] = [];

  let hideDeeperThan = Infinity;

  for (const row of rows) {
    if (row.depth > hideDeeperThan) {
      continue;
    }

    hideDeeperThan = row.kind === 'folder' && collapsed.has(row.fullPath) ? row.depth : Infinity;
    shown.push(row);
  }

  return shown;
}

export function folderPathsOf(rows: readonly TreeRow[]): Set<string> {
  return new Set(rows.filter((row) => row.kind === 'folder').map((row) => row.fullPath));
}

/** Keep only collapsed entries that still name a folder in the tree; same Set back when nothing changes. */
export function keepExistingFolders(collapsed: ReadonlySet<string>, rows: readonly TreeRow[]): ReadonlySet<string> {
  const folders = folderPathsOf(rows);
  const kept = new Set([...collapsed].filter((folder) => folders.has(folder)));

  return kept.size === collapsed.size ? collapsed : kept;
}

export function toggleInSet(set: ReadonlySet<string>, value: string): Set<string> {
  const next = new Set(set);

  if (next.has(value)) {
    next.delete(value);
  } else {
    next.add(value);
  }

  return next;
}

/** Path shown by "Copy relative path": what follows the root folder. */
export function relativeToRoot(fullPath: string, rootFolder = ''): string {
  const root = trimTrailingSlash(rootFolder);

  if (!root || root === '/' || !isWithin(root, fullPath)) {
    return fullPath;
  }

  return fullPath.slice(root.length);
}

/** Folder that a new file, new folder or dropped upload goes into. */
export function targetFolderFor(row: Pick<TreeRow, 'kind' | 'fullPath'>): string {
  if (row.kind === 'folder') {
    return row.fullPath;
  }

  const cut = row.fullPath.lastIndexOf('/');

  return cut <= 0 ? '/' : row.fullPath.slice(0, cut);
}

export interface LineChanges {
  additions: number;
  deletions: number;
}

/** Lines added and removed between the file's first recorded content and its latest version. */
export function countLineChanges(history: FileHistory | undefined): LineChanges {
  const counts: LineChanges = { additions: 0, deletions: 0 };

  if (!history?.originalContent) {
    return counts;
  }

  const unix = (text: string) => text.replace(/\r\n/g, '\n');
  const start = unix(history.originalContent);
  const latest = unix(history.versions.at(-1)?.content ?? '');

  if (start === latest) {
    return counts;
  }

  for (const part of diffLines(start, latest, { ignoreWhitespace: true })) {
    const lines = part.value.split('\n').length;

    if (part.added) {
      counts.additions += lines;
    } else if (part.removed) {
      counts.deletions += lines;
    }
  }

  return counts;
}
