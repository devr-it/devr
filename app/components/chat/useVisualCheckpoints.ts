import type { UIMessage } from 'ai';
import { useEffect, useRef, useState } from 'react';
import { createMessage } from '~/lib/common/messages/conversation';
import {
  checkpointTexts,
  VISUAL_CHECKPOINT_EVENT,
  type VisualCheckpointDetail,
} from '~/lib/stores/workspace/visual-edits';
import { WORK_DIR } from '~/utils/constants';

/** Folds queued visual-edit batches into one: later files win, labels add up. */
export function mergeVisualCheckpoints(batches: readonly VisualCheckpointDetail[]): VisualCheckpointDetail {
  return {
    files: Object.assign({}, ...batches.map((batch) => batch.files)),
    labels: batches.flatMap((batch) => batch.labels),
  };
}

/**
 * Visual edits become a checkpoint after a pause: a hidden note for the AI
 * and a "Visual edits" change card, so they can be restored like any build.
 * While the AI is answering they wait, to keep the conversation in order.
 */
export function useVisualCheckpoints(options: {
  busy: boolean;
  messageCount: number;
  tag: (body: string) => string;
  setMessages: (update: (messages: UIMessage[]) => UIMessage[]) => void;
}) {
  const queue = useRef<VisualCheckpointDetail[]>([]);
  const [queued, setQueued] = useState(0);
  const { busy, messageCount } = options;
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const onCheckpoint = (event: Event) => {
      const detail = (event as CustomEvent<VisualCheckpointDetail>).detail;

      if (detail && Object.keys(detail.files).length > 0) {
        queue.current.push(detail);
        setQueued((count) => count + 1);
      }
    };

    document.addEventListener(VISUAL_CHECKPOINT_EVENT, onCheckpoint);

    return () => document.removeEventListener(VISUAL_CHECKPOINT_EVENT, onCheckpoint);
  }, []);

  useEffect(() => {
    if (busy || messageCount === 0 || queue.current.length === 0) {
      return;
    }

    const { note, reply } = checkpointTexts(mergeVisualCheckpoints(queue.current.splice(0)), WORK_DIR);
    const { tag, setMessages } = latest.current;

    setMessages((messages) => [
      ...messages,
      createMessage({ role: 'user', text: tag(note), flags: ['hidden'] }) as unknown as UIMessage,
      createMessage({ role: 'assistant', text: reply }) as unknown as UIMessage,
    ]);
  }, [queued, busy, messageCount]);
}
