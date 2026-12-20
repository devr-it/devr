import { getCachedMessages, getCachedSnapshot, invalidateChatCache } from './chatCache';
import type { FileMap } from '~/lib/common/file-tree';
import { getMessagesById, setSnapshot, type ChatDatabase } from '~/lib/persistence/storage/db';

/** Read the record and files under one navigation ticket. Superseded reads never start more work. */
export async function readCheckpoint(db: ChatDatabase, key: string, byRecordId: boolean, current: () => boolean) {
  const load = byRecordId ? getMessagesById : getCachedMessages;
  const record = await load(db, key);

  if (!current()) {
    return undefined;
  }

  const saved = record?.messages.length ? await getCachedSnapshot(db, record.id) : undefined;

  return current() ? { record, saved } : undefined;
}

interface CheckpointRequest {
  id: string;
  alias?: string;
  message: string;
  summary?: string;
  streaming: boolean;
  current(): boolean;
}

interface FileSource {
  waitForExecutionQueue(): Promise<void>;
  files: { get(): FileMap };
}

/** The transcript already landed. Only a final, still-current checkpoint may hand off the route. */
export async function finalizeCheckpoint(
  db: ChatDatabase,
  source: FileSource,
  request: CheckpointRequest,
  onFailure: (error: unknown) => void,
) {
  const invalidate = () => {
    invalidateChatCache(request.id);

    if (request.alias && request.alias !== request.id) {
      invalidateChatCache(request.alias);
    }
  };

  invalidate();

  if (request.streaming || !request.current()) {
    return false;
  }

  await source.waitForExecutionQueue();

  if (!request.current()) {
    return false;
  }

  try {
    await setSnapshot(db, request.id, {
      chatIndex: request.message,
      files: source.files.get(),
      summary: request.summary,
    });
  } catch (error) {
    if (request.current()) {
      onFailure(error);
    }

    throw error;
  }

  invalidate();

  return request.current();
}
