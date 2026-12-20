import { Buffer } from 'buffer';
import { getEncoding } from 'istextorbinary';
import type { FileMap, File } from '~/lib/common/file-tree';
import type { PathWatcherEvent } from '~/lib/devr-runtime/types';

const utf8 = new TextDecoder('utf-8', { fatal: true });

function decode(bytes?: Uint8Array): Pick<File, 'content' | 'isBinary'> {
  if (!bytes?.length) {
    return { content: '', isBinary: false };
  }

  const shared = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (getEncoding(shared, { chunkLength: 100 }) === 'binary') {
    return { content: '', isBinary: true };
  }

  try {
    return { content: utf8.decode(bytes), isBinary: false };
  } catch {
    return { content: '', isBinary: false };
  }
}

/**
 * Accumulate deltas before publishing one immutable tree. Directory removals
 * see earlier writes in this batch as well as the saved tree.
 */
export function applyFileWatchEvents(files: FileMap, events: PathWatcherEvent[]) {
  const changes = new Map<string, FileMap[string]>();
  const current = (key: string) => (changes.has(key) ? changes.get(key) : files[key]);

  for (const event of events) {
    const path = event.path.replace(/\/+$/, '');
    const entry = current(path);

    switch (event.type) {
      case 'add_dir':
        if (entry?.type !== 'folder') {
          changes.set(path, { type: 'folder' });
        }

        break;
      case 'remove_dir': {
        const prefix = path + '/';

        for (const key of [...Object.keys(files), ...changes.keys()]) {
          if (key === path || key.startsWith(prefix)) {
            changes.set(key, undefined);
          }
        }
        break;
      }
      case 'remove_file':
        if (Object.hasOwn(files, path) || changes.has(path)) {
          changes.set(path, undefined);
        }

        break;
      case 'change':
      case 'add_file': {
        const body = decode(event.buffer);

        if (entry?.type !== 'file' || entry.content !== body.content || entry.isBinary !== body.isBinary) {
          changes.set(path, { ...entry, ...body, type: 'file' });
        }

        break;
      }
    }
  }

  if (!changes.size) {
    return undefined;
  }

  const next = { ...files };

  for (const [path, entry] of changes) {
    if (entry) {
      Object.defineProperty(next, path, { value: entry, enumerable: true, configurable: true, writable: true });
    } else {
      delete next[path];
    }
  }

  return next;
}
