import type { FileMap } from '~/lib/common/file-tree';
import { MEMORY_PATH, OLD_MEMORY_PATH } from '~/lib/team/project-memory';

const memory = new Set([MEMORY_PATH, OLD_MEMORY_PATH]);

/**
 * Agent requests need the memory document and path locks. Keep other file
 * metadata out of the request even if the workspace adds fields later.
 */
export function getChatRequestFiles(files: FileMap, nativeAgent: boolean): FileMap {
  if (!nativeAgent) {
    return files;
  }

  const visible: FileMap = Object.create(null);

  for (const [path, entry] of Object.entries(files)) {
    if (entry?.type === 'file' && memory.has(path)) {
      visible[path] = entry;
    } else if (entry?.isLocked) {
      const lock = {
        isLocked: true,
        ...(entry.lockedByFolder === undefined ? {} : { lockedByFolder: entry.lockedByFolder }),
      };
      visible[path] =
        entry.type === 'folder'
          ? { type: 'folder', ...lock }
          : {
              type: 'file',
              isBinary: entry.isBinary,
              content: '',
              ...lock,
            };
    }
  }

  return visible;
}
