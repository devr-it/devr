import type { UIMessage as Message } from 'ai';
import type { FileMap } from '~/lib/common/file-tree';
import type { ProjectAccess } from '~/lib/stores/collab';

/** Project files captured at a point in a conversation. */
export type Snapshot = {
  /** Id of the message the files belong to. */
  chatIndex: string;
  files: FileMap;
  summary?: string;

  /** On restore, keep the messages after `chatIndex` instead of trimming back to it. */
  preserveMessagesOnRestore?: boolean;
};

/**
 * One row in the snapshot store. The latest copy is keyed by chat id alone;
 * older copies are archived under a [chat, message] pair.
 */
export type ArchiveKey = [chat: string, message: string];

export type SnapshotRecord = {
  chatId: string | ArchiveKey;
  snapshot: Snapshot;
};

/** Where an imported chat's repository came from. */
export type IChatMetadata = { gitUrl: string; gitBranch?: string };

/** A saved chat as storage holds it. */
export type ChatHistoryItem = Record<'id' | 'timestamp', string> & {
  messages: Message[];
  urlId?: string;
  metadata?: IChatMetadata;

  /** Shown in the sidebar and the header. */
  description?: string;

  /** Team mode: who created the project. */
  ownerName?: string;
  ownerId?: string;

  /** Team mode: what the signed-in person may do with it. */
  access?: ProjectAccess;
};

/** One row of the sidebar's chat list; `useRecordId` links by record id instead of url id. */
export type ChatHistoryEntry = Pick<ChatHistoryItem, 'id' | 'timestamp' | 'ownerName' | 'ownerId' | 'access'> &
  Record<'urlId' | 'description', string> & { useRecordId?: boolean };
