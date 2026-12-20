import type { FileMap } from '~/lib/common/file-tree';
import { path } from '~/utils/path';

/**
 * The absolute path a model file action writes to. Relative paths are taken
 * from the working directory; anything that resolves outside it is refused.
 */
export function resolveProjectPath(workdir: string, filePath: string) {
  const absolute = path.isAbsolute(filePath) ? path.normalize(filePath) : path.join(workdir, filePath);
  const relative = path.relative(workdir, absolute);

  if (relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) {
    throw new Error(`This path leaves the project folder: ${filePath}`);
  }

  return absolute;
}

/** The first file in map order, used when the open file goes away. */
export function firstFilePath(files: FileMap) {
  for (const [entryPath, entry] of Object.entries(files)) {
    if (entry?.type === 'file') {
      return entryPath;
    }
  }

  return undefined;
}

/** The same set when membership would not change, else a copy with `item` added or removed. */
export function toggleMember<T>(set: Set<T>, item: T, present: boolean) {
  if (set.has(item) === present) {
    return set;
  }

  const next = new Set(set);

  if (present) {
    next.add(item);
  } else {
    next.delete(item);
  }

  return next;
}
