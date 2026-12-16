import { useMemo, useReducer } from 'react';
import { getMessageText } from '~/lib/persistence/messageMigration';
import { EnhancedStreamingMessageParser } from '~/lib/runtime/enhanced-message-parser';
import { StreamingMessageParser, type ParserCallbacks } from '~/lib/runtime/message-parser';
import { workbenchStore } from '~/lib/stores/workbench';
import { createScopedLogger } from '~/utils/logger';

const log = createScopedLogger('useMessageParser');

/*
 * Parser events feed the workbench. A file action is registered the moment it
 * opens so its content can stream into the editor; every other action kind is
 * registered only once its tag closes, when its body is complete and runnable.
 */
const toWorkbench: ParserCallbacks = {
  onArtifactOpen(artifact) {
    log.trace('artifact opened', artifact);
    workbenchStore.showWorkbench.set(true);
    workbenchStore.addArtifact(artifact);
  },
  onArtifactClose(artifact) {
    log.trace('artifact closed');
    workbenchStore.updateArtifact(artifact, { closed: true });
  },
  onActionOpen(event) {
    log.trace('action opened', event.action);

    if (event.action.type === 'file') {
      workbenchStore.addAction(event);
    }
  },
  onActionStream(event) {
    log.trace('action streaming', event.action);
    workbenchStore.runAction(event, true);
  },
  onActionClose(event) {
    log.trace('action closed', event.action);

    if (event.action.type !== 'file') {
      workbenchStore.addAction(event);
    }

    workbenchStore.runAction(event);
  },
};

/*
 * Two parsers with different trust. Model replies go through the enhanced
 * parser, which also turns code fences that name a file or hold commands into
 * actions. Text a person typed goes through the plain parser: only explicit
 * artifact tags (as folder/zip imports send) count, so a pasted shell snippet
 * is shown, never executed.
 */
const replyParser = new EnhancedStreamingMessageParser({ callbacks: toWorkbench });
const typedParser = new StreamingMessageParser({ callbacks: toWorkbench });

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

  // Both handlers only touch module-level parsers and the stable dispatch, so they are built once.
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
    [],
  );

  return { parsedMessages: renderedText, ...handlers };
}
