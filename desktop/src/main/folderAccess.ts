/*
 * Reading and writing inside a folder the person picked. No Electron here, so it is tested against temp folders.
 * Symbolic links are never followed: they are listed as skipped when reading and refused when writing.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  LIMITS,
  SKIPPED_DIRS,
  SKIPPED_FILES,
  UnsafePathError,
  isInside,
  looksLikeText,
  resolveInside,
  validateWriteBatch,
} from './pathSafety';

export interface FolderFile {
  /** POSIX path relative to the picked folder. */
  path: string;
  content: string;
  size: number;
}

export interface SkippedEntry {
  path: string;
  reason: 'too-large' | 'binary' | 'symlink' | 'limit' | 'unreadable';
}

export interface FolderSnapshot {
  name: string;
  files: FolderFile[];
  skipped: SkippedEntry[];
  /** True when a limit stopped the walk early. */
  truncated: boolean;
}

export async function readFolderContents(root: string): Promise<FolderSnapshot> {
  const realRoot = await fs.realpath(root);
  const files: FolderFile[] = [];
  const skipped: SkippedEntry[] = [];
  let total = 0;
  let truncated = false;

  async function walk(dir: string, rel: string, depth: number): Promise<void> {
    if (truncated) {
      return;
    }

    if (depth > LIMITS.maxDepth) {
      skipped.push({ path: rel, reason: 'limit' });
      return;
    }

    let entries;

    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      skipped.push({ path: rel || '.', reason: 'unreadable' });
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (truncated) {
        return;
      }

      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = path.join(dir, entry.name);

      if (entry.isSymbolicLink()) {
        skipped.push({ path: childRel, reason: 'symlink' });
        continue;
      }

      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) {
          await walk(childAbs, childRel, depth + 1);
        }

        continue;
      }

      if (!entry.isFile() || SKIPPED_FILES.has(entry.name)) {
        continue;
      }

      if (files.length >= LIMITS.maxFiles) {
        truncated = true;
        return;
      }

      try {
        const stat = await fs.stat(childAbs);

        if (stat.size > LIMITS.maxFileBytes) {
          skipped.push({ path: childRel, reason: 'too-large' });
          continue;
        }

        if (total + stat.size > LIMITS.maxTotalBytes) {
          truncated = true;
          return;
        }

        const buffer = await fs.readFile(childAbs);

        if (!looksLikeText(buffer)) {
          skipped.push({ path: childRel, reason: 'binary' });
          continue;
        }

        total += buffer.length;
        files.push({ path: childRel, content: buffer.toString('utf8'), size: buffer.length });
      } catch {
        skipped.push({ path: childRel, reason: 'unreadable' });
      }
    }
  }

  await walk(realRoot, '', 0);

  return { name: path.basename(realRoot), files, skipped, truncated };
}

/**
 * Writes text files inside `root`. Every path is checked before anything is written, then each parent folder is
 * re-checked on disk (after creating it) so a symbolic link inside the folder cannot redirect a write elsewhere.
 */
export async function writeFilesInto(root: string, input: unknown): Promise<{ written: string[] }> {
  const files = validateWriteBatch(input);
  const realRoot = await fs.realpath(root);
  const planned = files.map((f) => ({ ...f, absolute: resolveInside(realRoot, f.path) }));
  const written: string[] = [];

  for (const file of planned) {
    const parent = path.dirname(file.absolute);
    await assertNoSymlinkBetween(realRoot, parent);
    await fs.mkdir(parent, { recursive: true });

    const realParent = await fs.realpath(parent);

    if (!isInside(realRoot, realParent)) {
      throw new UnsafePathError(`"${file.path}" points outside the folder.`);
    }

    try {
      const existing = await fs.lstat(file.absolute);

      if (existing.isSymbolicLink() || !existing.isFile()) {
        throw new UnsafePathError(`"${file.path}" is not a regular file, so Devr will not replace it.`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    await fs.writeFile(file.absolute, file.content, 'utf8');
    written.push(file.path);
  }

  return { written };
}

/** Refuses if any existing folder between root and target is a symbolic link. */
async function assertNoSymlinkBetween(realRoot: string, target: string): Promise<void> {
  const rel = path.relative(realRoot, target);

  if (!rel) {
    return;
  }

  let current = realRoot;

  for (const segment of rel.split(path.sep)) {
    current = path.join(current, segment);

    try {
      const stat = await fs.lstat(current);

      if (stat.isSymbolicLink()) {
        throw new UnsafePathError(`"${path.relative(realRoot, current)}" is a link, so Devr will not write through it.`);
      }

      if (!stat.isDirectory()) {
        throw new UnsafePathError(`"${path.relative(realRoot, current)}" is a file, not a folder.`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }

      throw error;
    }
  }
}
