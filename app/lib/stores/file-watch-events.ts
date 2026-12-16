/*
 * Folds a batch of sandbox watcher notifications into the file map the editor shows.
 * The input map is never mutated: the first real change copies it, and when a batch
 * changes nothing the function returns undefined so callers can skip a store update.
 */
// The client build aliases the bare buffer specifier to a browser shim.
// eslint-disable-next-line unicorn/prefer-node-protocol
import { Buffer } from 'buffer';
import { getEncoding } from 'istextorbinary';
import type { FileMap } from './files';
import type { PathWatcherEvent } from '~/lib/devr-runtime/types';

type Entry = NonNullable<FileMap[string]>;

const strictUtf8 = new TextDecoder('utf8', { fatal: true });

/** How many leading bytes the text/binary sniffer looks at. */
const SNIFF_BYTES = 100;

export function applyFileWatchEvents(currentFiles: FileMap, events: PathWatcherEvent[]): FileMap | undefined {
  let draft: FileMap | undefined;

  const view = () => draft ?? currentFiles;
  const writable = () => (draft ??= { ...currentFiles });

  const put = (path: string, entry: Entry) => {
    writable()[path] = entry;
  };

  const drop = (path: string) => {
    delete writable()[path];
  };

  for (const event of events) {
    const path = stripTrailingSlashes(event.path);
    const known = view()[path];

    if (event.type === 'add_dir') {
      if (known?.type !== 'folder') {
        put(path, { type: 'folder' });
      }
    } else if (event.type === 'remove_dir') {
      for (const candidate of Object.keys(view())) {
        if (isSameOrInside(candidate, path)) {
          drop(candidate);
        }
      }
    } else if (event.type === 'add_file' || event.type === 'change') {
      /*
       * Binary detection only decides whether the editor may open the file. It is a
       * heuristic on the first bytes, so the odd text file can be flagged wrongly.
       */
      const isBinary = looksBinary(event.buffer);
      const content = isBinary ? '' : readText(event.buffer);
      const unchanged = known?.type === 'file' && known.content === content && known.isBinary === isBinary;

      if (!unchanged) {
        put(path, { ...known, type: 'file', content, isBinary } as Entry);
      }
    } else if (event.type === 'remove_file') {
      if (path in view()) {
        drop(path);
      }
    }

    // update_directory carries no information the map needs
  }

  return draft;
}

function stripTrailingSlashes(path: string): string {
  let end = path.length;

  while (end > 0 && path[end - 1] === '/') {
    end--;
  }

  return path.slice(0, end);
}

function isSameOrInside(candidate: string, folder: string): boolean {
  return candidate === folder || candidate.startsWith(`${folder}/`);
}

function readText(bytes: Uint8Array | undefined): string {
  if (!bytes?.byteLength) {
    return '';
  }

  try {
    return strictUtf8.decode(bytes);
  } catch (error) {
    // not valid UTF-8 even though the sniffer said text: show it as empty
    console.log(error);
    return '';
  }
}

function looksBinary(bytes: Uint8Array | undefined): boolean {
  if (!bytes) {
    return false;
  }

  // wrap the same memory instead of copying it; the sniffer wants a Node-style Buffer
  const shared = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  return getEncoding(shared, { chunkLength: SNIFF_BYTES }) === 'binary';
}
