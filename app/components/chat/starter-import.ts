/*
 * The parts of opening a starter template that need no browser: turning the
 * template's files into a project snapshot, and wording what went wrong.
 */
import type { FileMap } from '~/lib/stores/files';

/**
 * The snapshot for a fresh starter project: every file under `workDir`, plus
 * an entry for each folder on the way to it (the project folder included).
 */
export function starterSnapshotFiles(files: Array<{ path: string; content: string }>, workDir: string): FileMap {
  const snapshot: FileMap = {};

  for (const file of files) {
    const relative = file.path.replace(/^\/+/, '');
    const folders = relative.split('/').slice(0, -1);

    let folder = workDir;

    snapshot[folder] = { type: 'folder' };

    for (const name of folders) {
      folder = `${folder}/${name}`;
      snapshot[folder] = { type: 'folder' };
    }

    snapshot[`${workDir}/${relative}`] = { type: 'file', content: file.content, isBinary: false };
  }

  return snapshot;
}

export const STARTER_TIMEOUT_MESSAGE = 'Loading the starter template timed out. Please try again.';

/** What the error card says: a timeout wins over whatever the aborted request threw. */
export function starterErrorMessage(cause: unknown, timedOut: boolean): string {
  if (timedOut) {
    return STARTER_TIMEOUT_MESSAGE;
  }

  if (cause instanceof Error && cause.message) {
    return cause.message;
  }

  return 'The starter project could not be created.';
}
