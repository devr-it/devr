import { createTwoFilesPatch } from 'diff';
import { WORK_DIR } from './constants';
import type { FileMap } from '~/lib/stores/files';

/*
 * What changed in the project since a baseline, in the most compact form for
 * the model: a unified diff, or the whole file when that is shorter.
 */

interface ModifiedFile {
  type: 'diff' | 'file';
  content: string;
}

type FileModifications = Record<string, ModifiedFile>;

/**
 * A unified diff of one file's two versions without the `---`/`+++` header
 * (both sides are the same path, so it only costs tokens). Undefined when the
 * versions are the same.
 */
export function diffFiles(fileName: string, oldFileContent: string, newFileContent: string): string | undefined {
  const patch = createTwoFilesPatch(fileName, fileName, oldFileContent, newFileContent);
  const header = `--- ${fileName}\n+++ ${fileName}\n`;
  const at = patch.indexOf(header);
  const hunks = at === -1 ? patch : patch.slice(at + header.length);

  return hunks === '' ? undefined : hunks;
}

/**
 * For each file with a baseline, its change since then: whichever of the
 * diff and the current content is shorter. Unchanged files, folders and
 * deleted files are left out; undefined when nothing changed.
 */
export function computeFileModifications(
  files: FileMap,
  modifiedFiles: Map<string, string>,
): FileModifications | undefined {
  const changes: FileModifications = {};

  for (const [path, baseline] of modifiedFiles) {
    const file = files[path];

    if (file?.type !== 'file') {
      continue;
    }

    const diff = diffFiles(path, baseline, file.content);

    if (diff === undefined) {
      continue;
    }

    changes[path] =
      diff.length > file.content.length ? { type: 'file', content: file.content } : { type: 'diff', content: diff };
  }

  return Object.keys(changes).length > 0 ? changes : undefined;
}

const PROJECT_PREFIX = `${WORK_DIR}/`;

/** The path inside the project, without the work directory in front. */
export function extractRelativePath(filePath: string): string {
  return filePath.startsWith(PROJECT_PREFIX) ? filePath.slice(PROJECT_PREFIX.length) : filePath;
}
