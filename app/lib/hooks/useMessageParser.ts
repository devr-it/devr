import { useMemo, useReducer, useState } from 'react';
import { getMessageText } from '~/lib/common/messages/conversation';
import { MarkupDecoder, type DecoderEvent } from '~/lib/runtime/transcript/markup-decoder';
import { ReplyDecoder } from '~/lib/runtime/transcript/reply-decoder';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { createScopedLogger } from '~/utils/logger';

const log = createScopedLogger('useMessageParser');

/*
 * Parser events feed the workbench. A file action is registered the moment it
 * opens so its content can stream into the editor; every other action kind is
 * registered only once its tag closes, when its body is complete and runnable.
 */
function toWorkbench(event: DecoderEvent) {
  log.trace(event.kind, event.phase);

  if (event.kind === 'artifact') {
    if (event.phase === 'open') {
      workbenchStore.showWorkbench.set(true);
      workbenchStore.addArtifact(event.data);
    } else {
      workbenchStore.updateArtifact(event.data, { closed: true });
    }

    return;
  }

  const { data, phase } = event;
  const registration = data.action.type === 'file' ? 'open' : 'close';

  if (phase === registration) {
    workbenchStore.addAction(data);
  }

  if (phase === 'stream') {
    workbenchStore.runAction(data, true);
  }

  if (phase === 'close') {
    workbenchStore.runAction(data);
  }
}

const ARTIFACT_TAG = /<devrArtifact\b[^>]*>[\s\S]*?<\/devrArtifact\s*>/gi;
const ACTION_TAG = /<devrAction\b[^>]*>[\s\S]*?<\/devrAction\s*>/gi;

function withoutActionTags(text: string) {
  return text.replace(ARTIFACT_TAG, '').replace(ACTION_TAG, '');
}

type ParsedByIndex = { [index: number]: string };

type TextChange = { kind: 'clear' } | { kind: 'append'; additions: Map<number, string> };

/** Rendered text per message index only ever grows while a chat is open; switching chats clears it. */
function applyTextChange(current: ParsedByIndex, change: TextChange): ParsedByIndex {
  if (change.kind === 'clear') {
    return {};
  }

  const next = { ...current };

  for (const [index, text] of change.additions) {
    next[index] = (next[index] ?? '') + text;
  }

  return next;
}

export function useMessageParser() {
  const [renderedText, dispatch] = useReducer(applyTextChange, {});

  /*
   * Each mounted transcript owns its cursors, even when two chats reuse a message ID.
   * Only model replies can turn code fences into actions. Pasted code stays text.
   */
  const [replyParser] = useState(() => new ReplyDecoder({ onEvent: toWorkbench }));
  const [typedParser] = useState(() => new MarkupDecoder({ onEvent: toWorkbench }));

  const handlers = useMemo(
    () => ({
      /**
       * Call before showing another chat. Each parser reports a message's
       * artifacts once per id, so leftover state would either hide the new
       * chat's artifacts or pile them on top of the previous ones.
       */
      resetParsedMessages() {
        for (const parser of [replyParser, typedParser]) {
          parser.reset();
        }

        dispatch({ kind: 'clear' });
      },

      /** Runs the transcript through the parsers; new text they emit is appended per message index. */
      parseMessages(transcript: Array<{ id: string; role?: string }>, streaming: boolean, allowCodeActions = true) {
        const additions = new Map<number, string>();

        transcript.forEach((message, index) => {
          if (message.role !== 'assistant' && message.role !== 'user') {
            return;
          }

          const text = getMessageText(message);
          const safeText = allowCodeActions ? text : withoutActionTags(text);

          const emitted =
            message.role === 'user'
              ? typedParser.parse(message.id, safeText)
              : replyParser.parse(message.id, safeText, !streaming);

          if (emitted) {
            additions.set(index, emitted);
          }
        });

        if (additions.size > 0) {
          dispatch({ kind: 'append', additions });
        }
      },
    }),
    [replyParser, typedParser],
  );

  return { parsedMessages: renderedText, ...handlers };
}
