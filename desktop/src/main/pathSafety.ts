/*
 * Path rules for the folder bridge. The Studio only ever sends paths relative to a folder the person picked;
 * these helpers make sure such a path can never point outside that folder. Pure (node:path only), unit-tested.
 */
import path from 'node:path';

export const LIMITS = {
  /** Files larger than this are listed as skipped, not read. */
  maxFileBytes: 1024 * 1024,
  /** Stop reading once this much text has been collected. */
  maxTotalBytes: 25 * 1024 * 1024,
  maxFiles: 5000,
  maxDepth: 32,
  /** Per writeFiles call. */
  maxWriteFiles: 2000,
  maxWriteBytes: 50 * 1024 * 1024,
  maxPathLength: 1024,
} as const;

export const SKIPPED_DIRS: ReadonlySet<string> = new Set(['node_modules', '.git', '.hg', '.svn']);
export const SKIPPED_FILES: ReadonlySet<string> = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

export class UnsafePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafePathError';
  }
}

/**
 * Checks a relative path from the Studio and returns it in POSIX form ("src/app.tsx").
 * Rejects absolute paths, drive letters, "..", NUL bytes, skipped folders and empty segments.
 */
export function normalizeRelativePath(input: unknown): string {
  if (typeof input !== 'string') {
    throw new UnsafePathError('A file path must be text.');
  }

  if (!input || input.length > LIMITS.maxPathLength) {
    throw new UnsafePathError('A file path is empty or too long.');
  }

  if (input.includes('\0')) {
    throw new UnsafePathError('A file path contains an invalid character.');
  }

  const unified = input.replace(/\\/g, '/');

  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified) || unified.startsWith('~')) {
    throw new UnsafePathError(`"${input}" must be relative to the folder.`);
  }

  const segments = unified.split('/').filter((s) => s !== '' && s !== '.');

  if (segments.length === 0) {
    throw new UnsafePathError('A file path is empty.');
  }

  for (const segment of segments) {
    if (segment === '..') {
      throw new UnsafePathError(`"${input}" points outside the folder.`);
    }

    // Windows treats "name." and "name " as "name", and ":" introduces alternate data streams.
    if (/[<>:"|?*]/.test(segment) || /[. ]$/.test(segment)) {
      throw new UnsafePathError(`"${input}" has a name that is not allowed.`);
    }

    if (SKIPPED_DIRS.has(segment)) {
      throw new UnsafePathError(`"${input}" is inside ${segment}, which Devr never writes to.`);
    }
  }

  return segments.join('/');
}

/** True if `target` is `root` itself or inside it. Both must be absolute. */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Resolves a Studio path inside `root`, throwing if it would escape. */
export function resolveInside(root: string, relativePath: unknown): string {
  const rel = normalizeRelativePath(relativePath);
  const absolute = path.resolve(root, ...rel.split('/'));

  if (!isInside(root, absolute) || absolute === path.resolve(root)) {
    throw new UnsafePathError(`"${String(relativePath)}" points outside the folder.`);
  }

  return absolute;
}

/** Heuristic: text files have no NUL bytes in their first 8 KB. */
export function looksLikeText(sample: Uint8Array): boolean {
  const end = Math.min(sample.length, 8192);

  for (let i = 0; i < end; i++) {
    if (sample[i] === 0) {
      return false;
    }
  }

  return true;
}

export interface FileToWrite {
  path: string;
  content: string;
}

/** Validates the shape and size of a writeFiles batch before anything touches the disk. */
export function validateWriteBatch(files: unknown): FileToWrite[] {
  if (!Array.isArray(files)) {
    throw new UnsafePathError('Files must be a list of { path, content }.');
  }

  if (files.length === 0) {
    return [];
  }

  if (files.length > LIMITS.maxWriteFiles) {
    throw new UnsafePathError(`Too many files at once (at most ${LIMITS.maxWriteFiles}).`);
  }

  let total = 0;
  const seen = new Set<string>();
  const out: FileToWrite[] = [];

  for (const file of files) {
    if (!file || typeof file !== 'object' || typeof (file as FileToWrite).content !== 'string') {
      throw new UnsafePathError('Each file needs a path and text content.');
    }

    const rel = normalizeRelativePath((file as FileToWrite).path);
    const key = rel.toLowerCase();

    if (seen.has(key)) {
      throw new UnsafePathError(`"${rel}" appears twice.`);
    }

    seen.add(key);
    total += Buffer.byteLength((file as FileToWrite).content, 'utf8');

    if (total > LIMITS.maxWriteBytes) {
      throw new UnsafePathError('These files are too large to save at once.');
    }

    out.push({ path: rel, content: (file as FileToWrite).content });
  }

  return out;
}
