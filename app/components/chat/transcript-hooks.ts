import type { UIMessage } from 'ai';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'react-toastify';
import type { DataCheckpointSummary } from './CheckpointRow';
import { dataCheckpointsFrom } from './transcript-model';
import { chatId, db, forkChat } from '~/lib/persistence';
import { getMessageText } from '~/lib/persistence/messageMigration';
import { EnhancedStreamingMessageParser } from '~/lib/runtime/enhanced-message-parser';
import { userMessage } from '~/utils/userMessage';

/* State the transcript derives from outside the message list: archive display text, data checkpoints, forking. */

/** A message with the display text useMessageParser made from its raw model output. */
export type ParsedMessage = UIMessage & { parsedContent?: string };

const NONE: ParsedMessage[] = [];

// After a build, the save needs a moment to land before the checkpoint list reflects it.
const DATA_CHECK_DELAY_MS = 1500;

/**
 * Messages restored from a snapshot, made displayable. The snapshot already
 * holds what they changed, so their actions are never run, and no artifact
 * cards are drawn for files that are already in place.
 */
export function useArchivedTranscript(archived: readonly UIMessage[] | undefined): ParsedMessage[] {
  return useMemo(() => {
    if (!archived?.length) {
      return NONE;
    }

    const textOnly = new EnhancedStreamingMessageParser({ artifactElement: () => '' });

    return archived.map((message): ParsedMessage => {
      if (message.role !== 'assistant') {
        return message;
      }

      return { ...message, parsedContent: textOnly.parse(message.id, getMessageText(message), true) };
    });
  }, [archived]);
}

/** Which checkpoints also kept the app's Dev data, refreshed once each build settles. */
export function useDataCheckpoints(project: string | undefined, building: boolean, checkpointCount: number) {
  const [byMessage, setByMessage] = useState(() => new Map<string, DataCheckpointSummary>());

  useEffect(() => {
    if (building || !project) {
      return undefined;
    }

    const stop = new AbortController();

    const timer = window.setTimeout(() => {
      fetch(`/api/checkpoints?project=${encodeURIComponent(project)}`, { signal: stop.signal })
        .then((reply) => (reply.ok ? reply.json() : null))
        .then((body: unknown) => setByMessage(dataCheckpointsFrom(body)))

        // Offline, or superseded by a newer run of this effect: keep what is on screen.
        .catch(() => undefined);
    }, DATA_CHECK_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
      stop.abort();
    };
  }, [project, building, checkpointCount]);

  return byMessage;
}

/** Copies the chat up to a message into a new chat and opens it. */
export function useForkChat() {
  const open = useNavigate();

  return useCallback(
    async (upTo: string) => {
      const original = chatId.get();

      if (!db || !original) {
        toast.error('Saved chats are not available here, so this chat cannot be forked.');
        return;
      }

      try {
        const copyId = await forkChat(db, original, upTo);
        open(`/chat/${copyId}`);
      } catch (failure) {
        console.error('Fork failed', failure);
        toast.error(userMessage(failure, 'This chat could not be copied. Try again.'));
      }
    },
    [open],
  );
}
