import { useStore } from '@nanostores/react';
import { forwardRef, memo, useCallback, useMemo } from 'react';
import { useLocation } from 'react-router';
import { AssistantMessage } from './AssistantMessage';
import { isModelThinking, ThinkingIndicator } from './Thinking';
import { UserMessage } from './UserMessage';
import type { ReplyWiring } from './reply-props';
import { useArchivedTranscript, useDataCheckpoints, useForkChat, type ParsedMessage } from './transcript-hooks';
import { rewindSearch, rowKeys } from './transcript-model';
import { getMessageText, hasMessageFlag } from '~/lib/common/messages/conversation';
import { AUTO_CONTINUE_FLAG } from '~/lib/common/planning/agentLoop';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { chatId } from '~/lib/persistence';
import { numberCheckpoints } from '~/lib/team/checkpoints';
import { classNames } from '~/utils/classNames';

/*
 * A message as the transcript draws it. useMessageParser turns the model's raw
 * text (with its artifact and action tags) into display text, which rides
 * along as `parsedContent` because v5 messages have no `content` to replace.
 */
export type DisplayMessage = ParsedMessage;

interface TranscriptInput {
  /** This session's conversation, parsed for display. */
  messages: DisplayMessage[];

  /** Earlier messages restored from a snapshot, drawn above the live ones. */
  archivedMessages: readonly ParsedMessage[];

  /** The newest reply is still arriving. */
  isStreaming: boolean;
}

type MessagesProps = ReplyWiring & Partial<TranscriptInput> & { id?: string; className?: string };

const EMPTY: DisplayMessage[] = [];

// Replies from an earlier session have settled tool calls; nothing can answer them now.
const ignoreToolAnswer = () => undefined;

/** Stands in for a hidden automatic continuation of a build. */
function ContinuingNote() {
  return (
    <div role="status" className="mt-2 flex items-center gap-1.5 px-1 text-[12px] text-devr-elements-textTertiary">
      <span aria-hidden="true" className="i-ph:arrow-clockwise text-[13px]" />
      Continuing…
    </div>
  );
}

const Transcript = forwardRef<HTMLDivElement, MessagesProps>((props, ref) => {
  const live = props.messages ?? EMPTY;
  const streaming = props.isStreaming ?? false;

  const wiring = {
    append: props.append,
    chatMode: props.chatMode,
    setChatMode: props.setChatMode,
    model: props.model,
    provider: props.provider,
  };

  const { search } = useLocation();
  const project = useStore(chatId);
  const fork = useForkChat();
  const canEdit = useCanEdit();

  const archive = useArchivedTranscript(props.archivedMessages);
  const rows = useMemo(() => archive.concat(live), [archive, live]);
  const keys = useMemo(() => rowKeys(rows.map((row) => row.id)), [rows]);
  const checkpoints = useMemo(() => numberCheckpoints(rows), [rows]);
  const keptData = useDataCheckpoints(project, streaming, checkpoints.size);

  // Rewinding reloads the page at that point of the conversation.
  const rewind = useCallback(
    (upTo: string) => {
      window.location.search = rewindSearch(search, upTo);
    },
    [search],
  );

  const drawRow = (row: DisplayMessage, at: number) => {
    if (hasMessageFlag(row, 'hidden')) {
      return hasMessageFlag(row, AUTO_CONTINUE_FLAG) ? <ContinuingNote key={keys[at]} /> : null;
    }

    const newest = at === rows.length - 1;
    const arriving = streaming && newest;

    // Replies get the parsed display text: their raw parts still carry artifact and action tags.
    const bubble =
      row.role === 'user' ? (
        <UserMessage content={getMessageText(row)} parts={row.parts} />
      ) : (
        <AssistantMessage
          {...wiring}
          messageId={row.id}
          content={row.parsedContent ?? getMessageText(row)}
          parts={row.parts}
          isStreaming={arriving}
          isLast={newest}
          checkpoint={arriving ? undefined : checkpoints.get(row.id)}
          checkpointData={keptData.get(row.id)}
          onRewind={canEdit ? rewind : undefined}
          onFork={fork}
          addToolResult={at < archive.length ? ignoreToolAnswer : props.addToolResult}
        />
      );

    return (
      <div key={keys[at]} className={classNames('flex w-full py-1.5', at > 0 && 'mt-3')}>
        <div className="grid w-full grid-cols-1">{bubble}</div>
      </div>
    );
  };

  return (
    <div ref={ref} id={props.id} className={props.className}>
      {rows.map(drawRow)}
      {isModelThinking(live, streaming) && <ThinkingIndicator />}
    </div>
  );
});

export const Messages = memo(Transcript);
