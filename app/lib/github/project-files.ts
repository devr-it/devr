import type { PushFile } from './api';
import type { FileMap } from '~/lib/common/file-tree';
import { WORK_DIR } from '~/utils/constants';

/*
 * Which project files go to GitHub: the source, never installed packages,
 * build output or secrets.
 */

const SKIPPED_FOLDERS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.cache',
  '.turbo',
  '.vite',
  'coverage',
]);

/** 50 MB is GitHub's soft limit per file; stay well under it. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function skipped(path: string): boolean {
  const parts = path.split('/');
  const name = parts[parts.length - 1];

  return (
    parts.some((part) => SKIPPED_FOLDERS.has(part)) ||
    (name.startsWith('.env') && name !== '.env.example') ||
    name === '.DS_Store' ||
    name.endsWith('.log')
  );
}

export function projectFilesForPush(
  files: FileMap,
  root = WORK_DIR,
): { files: Record<string, PushFile>; skipped: string[] } {
  const result: Record<string, PushFile> = {};
  const tooLarge: string[] = [];
  const prefix = `${root.replace(/\/$/, '')}/`;

  for (const [fullPath, entry] of Object.entries(files)) {
    if (entry?.type !== 'file' || !fullPath.startsWith(prefix)) {
      continue;
    }

    const path = fullPath.slice(prefix.length);

    if (!path || skipped(path)) {
      continue;
    }

    if (entry.isBinary && !entry.content) {
      // The runtime saw a binary file but did not load its bytes.
      continue;
    }

    const bytes = entry.isBinary ? Math.floor((entry.content.length * 3) / 4) : new Blob([entry.content]).size;

    if (bytes > MAX_FILE_BYTES) {
      tooLarge.push(path);
      continue;
    }

    result[path] = { content: entry.content, encoding: entry.isBinary ? 'base64' : 'utf-8' };
  }

  return { files: result, skipped: tooLarge };
}
