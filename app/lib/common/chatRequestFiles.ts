import type { FileMap } from '~/lib/stores/files';
import { MEMORY_PATH, OLD_MEMORY_PATH } from '~/lib/team/project-memory';

/**
 * Chooses which files ride along with a chat request.
 *
 * Classic mode sends the whole map. The native agent opens files itself with
 * tools, so it only gets what the server prompt must know up front: project
 * memory in full, and every locked path with file bodies blanked out.
 */
export function getChatRequestFiles(files: FileMap, nativeAgent: boolean): FileMap {
  if (!nativeAgent) {
    return files;
  }

  const kept = Object.entries(files).flatMap(([filePath, item]): Array<[string, NonNullable<typeof item>]> => {
    if (!item) {
      return [];
    }

    if ((filePath === MEMORY_PATH || filePath === OLD_MEMORY_PATH) && item.type === 'file') {
      return [[filePath, item]];
    }

    if (!item.isLocked) {
      return [];
    }

    return [[filePath, item.type === 'file' ? { ...item, content: '' } : item]];
  });

  return Object.fromEntries(kept);
}
