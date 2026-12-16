import type { FileMap } from '~/lib/stores/files';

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
export type SnapshotRecord = {
  chatId: string | [chat: string, message: string];
  snapshot: Snapshot;
};
