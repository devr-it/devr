/*
 * Reopening a chat from its saved project snapshot.
 *
 * A snapshot holds the project files as they were after one message (its
 * `chatIndex`). Reopening shows the messages after that point behind a short
 * "restored" note, and keeps the earlier ones aside as archived history,
 * unless the snapshot asks to keep every message on screen.
 */
import { generateId as newMessageId, type UIMessage as ChatMessage } from 'ai';
import { createMessage as buildMessage, getMessageText as textOf, type AnyPart } from './messageMigration';
import type { Snapshot } from './types';
import type { FileSystemTree as RuntimeTree } from '~/lib/devr-runtime/types';
import type { FileMap as SavedFiles } from '~/lib/stores/files';
import type { ContextAnnotation as LegacyNote } from '~/types/context';
import { WORK_DIR as PROJECT_ROOT } from '~/utils/constants';
import { detectProjectCommands as findCommands } from '~/utils/projectCommands';

/** Text of the assistant note added when a project is reopened from its snapshot. */
export const RESTORED_NOTICE_TEXT = 'Restored this project from its last saved version.';

export interface SnapshotHistoryRange {
  /** Index of the snapshot's message, or -1 when it is missing or after `end`. */
  start: number;

  /** One past the last message to show. */
  end: number;
}

/**
 * Which messages a restore covers: everything up to `rewindId` (all of them
 * without one, or when it is unknown), starting at the snapshot's message.
 */
export function getSnapshotHistoryRange(list: ChatMessage[], snapshot: Snapshot, rewindId: string | null) {
  const indexOf = (id: string | null) => (id === null ? -1 : list.findIndex((message) => message.id === id));
  const rewindAt = indexOf(rewindId);
  const end = rewindAt < 0 ? list.length : rewindAt + 1;
  const snapshotAt = indexOf(snapshot.chatIndex);

  const range: SnapshotHistoryRange = { start: snapshotAt < end ? snapshotAt : -1, end };

  return range;
}

/**
 * The messages to show and those to archive for a restore over `range`.
 * Without a usable snapshot message, or when the snapshot keeps its
 * messages, everything up to `end` stays visible and nothing is archived.
 */
export function prepareSnapshotMessages(list: ChatMessage[], snapshot: Snapshot, { start, end }: SnapshotHistoryRange) {
  const keepAll = start < 0 || Boolean(snapshot.preserveMessagesOnRestore);
  const archived: ChatMessage[] = keepAll ? [] : list.slice(0, start + 1);
  const after = keepAll ? list.slice(0, end) : list.slice(start + 1, end);
  const visible = keepAll ? after : [...restoredNotice(list[start].id, snapshot.summary), ...after];

  return { archived, visible };
}

const START_ACTION = /<devrAction\b[^>]*\btype\s*=\s*["']start["']/;

/**
 * Install and start commands for the restored project, or undefined when
 * there is nothing to run or the visible messages already start it.
 */
export async function getRestoredProjectCommands(snapshot: Snapshot, shown: ChatMessage[]) {
  if (shown.some((message) => message.role === 'assistant' && START_ACTION.test(textOf(message)))) {
    return undefined;
  }

  const rootPrefix = PROJECT_ROOT + '/';

  const sources = Object.entries(snapshot.files).flatMap(([fullPath, entry]) => {
    if (entry?.type !== 'file') {
      return [];
    }

    const path = fullPath.startsWith(rootPrefix) ? fullPath.slice(rootPrefix.length) : fullPath;
    const generated = path.split('/').includes('node_modules');

    return generated ? [] : [{ path, content: entry.content }];
  });

  const found = await findCommands(sources);
  const runnable = Boolean(found.setupCommand || found.startCommand);

  return runnable ? found : undefined;
}

/*
 * A hidden user turn and the assistant's "restored" note, which takes the id
 * of the snapshot's message. Both are written in the current shape (parts,
 * metadata flags) and the legacy one (annotations), which older readers of
 * stored chats still use.
 */
/** Neither restore message is ever written back to storage. */
const SKIP_STORE = ['no-store'];

function restoredNotice(snapshotMessageId: string, summary: Snapshot['summary']): ChatMessage[] {
  const hiddenAsk = buildMessage({
    role: 'user',
    id: newMessageId(),
    flags: [...SKIP_STORE, 'hidden'],
    text: 'Restore project from snapshot',
  }) as ChatMessage;

  const reply = buildMessage({
    role: 'assistant',
    text: RESTORED_NOTICE_TEXT,
    flags: SKIP_STORE,
    id: snapshotMessageId,
  });

  const parts: AnyPart[] = [{ type: 'text', text: RESTORED_NOTICE_TEXT }];
  const annotations: Array<string | LegacyNote> = [...SKIP_STORE];

  if (summary) {
    const chatId = snapshotMessageId;
    parts.push({ type: 'data-chatSummary', data: { chatId, summary } });
    annotations.push({ type: 'chatSummary', chatId, summary });
  }

  // Both shapes travel together: `parts` for current readers, `annotations` for older stored-chat readers.
  const note = Object.assign({}, reply, { parts, annotations }) as unknown as ChatMessage;

  return [hiddenAsk, note];
}

function decodeBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

/**
 * The runtime file tree for snapshot entries, and the same entries keyed by
 * their normalised path under `workdir`. Paths may be absolute (under
 * `workdir`) or relative; `.` and empty segments are dropped and `..` is
 * refused, so a snapshot cannot write outside the project.
 */
export function buildSnapshotTree(entries: Array<[string, SavedFiles[string]]>, workdir: string) {
  const emptyFolder = (): RuntimeTree => Object.create(null);
  const tree = emptyFolder();
  const restoredFiles: SavedFiles = {};
  const root = `${workdir}/`;

  for (const [entryPath, entry] of entries) {
    if (!entry) {
      continue;
    }

    const relative = entryPath.startsWith(root) ? entryPath.slice(root.length) : entryPath;
    const segments = relative.split('/').filter((segment) => segment !== '' && segment !== '.');

    if (segments.length === 0) {
      continue;
    }

    if (segments.includes('..')) {
      throw new Error(`Invalid snapshot path: ${entryPath}`);
    }

    const name = segments[segments.length - 1];
    const parents = segments.slice(0, -1);

    let folder = tree;

    for (const parent of parents) {
      const node = (folder[parent] ??= { directory: emptyFolder() });

      if (!('directory' in node)) {
        throw new Error(`Invalid snapshot directory: ${entryPath}`);
      }

      folder = node.directory;
    }

    if (entry.type === 'folder') {
      folder[name] ??= { directory: emptyFolder() };
    } else {
      folder[name] = { file: { contents: entry.isBinary ? decodeBase64(entry.content) : entry.content } };
    }

    restoredFiles[root + segments.join('/')] = entry;
  }

  return { restoredFiles, tree };
}
