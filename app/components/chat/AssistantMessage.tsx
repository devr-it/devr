import { usageUnits } from '@devr/cloud/usage-units';
import { memo, type ComponentProps } from 'react';
import { CheckpointRow, type DataCheckpointSummary } from './CheckpointRow';
import { Markdown } from './Markdown';
import { ThinkingDetails } from './Thinking';
import { ToolInvocations } from './ToolInvocations';
import { readContextFiles, readSummary, readUsage, type ReplyAnnotation } from './assistant-reply';
import { BuildPause, ReplyHeader, RestoredDivider } from './reply-chrome';
import type { ActOnMessage, ReplyWiring } from './reply-props';
import * as stored from '~/lib/common/messages/conversation';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import { RESTORED_NOTICE_TEXT } from '~/lib/persistence/history/chat-snapshot';
import { describeBuildSpend, spendFromParts } from '~/lib/team/ai-usage';
import type { CheckpointInfo } from '~/lib/team/checkpoints';
import { unitsFromParts } from '~/lib/team/usage-units';

type ToolNotes = ComponentProps<typeof ToolInvocations>['toolCallAnnotations'];

/** `isStreaming`: tokens are still arriving. `isLast`: only the newest reply offers Continue after a pause. */
type ReplyFlags = Partial<Record<'isStreaming' | 'isLast', boolean>>;

type AssistantMessageProps = ReplyWiring &
  ReplyFlags & {
    /** The reply's display text, artifact and action tags already taken out. */
    content?: unknown;

    /** Server notes (summary, context files, usage, tool calls), as stored on the message. */
    annotations?: unknown;
    parts: stored.AnyPart[] | undefined;
    messageId?: string;

    /** Offered in the header (rewind only when there is no checkpoint row to do it). */
    onRewind?: ActOnMessage;
    onFork?: ActOnMessage;

    /** A build reply's checkpoint, and whether it also kept the app's data. */
    checkpoint?: CheckpointInfo;
    checkpointData?: DataCheckpointSummary;
  };

const UNPRICED_NOTE = 'Some steps used a model without a known price; their tokens are not in this amount.';

/* One reply from Devr: header, thinking, the build's tool steps or its text, cost, budget pause and checkpoint. */
export const AssistantMessage = memo((props: AssistantMessageProps) => {
  const { parts, messageId: id, checkpoint, chatMode, append, model, provider } = props;
  const streaming = Boolean(props.isStreaming);

  // Devr Cloud: people see the edition's units, never dollars or tokens.
  const cloud = useTeamDefaults()?.platformKeysOnly === true;

  /*
   * Chat.client passes `content` already parsed, with artifact and action tags
   * removed. The parts still hold those raw tags, so they are only a fallback.
   */
  const body = typeof props.content === 'string' ? props.content : stored.getMessageText({ parts });

  if (body.trim() === RESTORED_NOTICE_TEXT) {
    return <RestoredDivider />;
  }

  const notes = stored.getMessageAnnotations({ annotations: props.annotations, parts } as stored.AnyMessage);
  const replyNotes = notes as ReplyAnnotation[];
  const toolNotes = replyNotes.filter((note) => note.type === 'toolCall') as unknown as ToolNotes;

  // isToolPart covers both the v4 'tool-invocation' parts and the v5 `tool-<name>` ones.
  const toolSteps = parts?.filter(stored.isToolPart) ?? [];
  const asToolList = chatMode === 'build' && toolSteps.length > 0;

  // Cost of this reply (one build) so far.
  const spend = spendFromParts(parts);
  const used = cloud && usageUnits ? unitsFromParts(parts, usageUnits) : null;

  return (
    <div className="w-full overflow-hidden">
      <ReplyHeader
        messageId={id}
        summary={readSummary(replyNotes)}
        contextFiles={readContextFiles(replyNotes)}
        usage={cloud ? undefined : readUsage(replyNotes)}
        rewind={checkpoint ? undefined : props.onRewind}
        fork={props.onFork}
      />

      <ThinkingDetails text={stored.getReasoningText({ parts } as stored.AnyMessage)} />

      {asToolList ? (
        <ToolInvocations
          toolInvocations={toolSteps}
          toolCallAnnotations={toolNotes}
          orderedParts={parts}
          addToolResult={props.addToolResult}
        />
      ) : (
        <Markdown
          html
          isStreaming={streaming}
          setChatMode={props.setChatMode}
          {...{ append, chatMode, model, provider }}
        >
          {body}
        </Markdown>
      )}

      {cloud ? (
        used ? (
          <p className="mt-2 text-[11.5px] text-devr-elements-textTertiary">
            This build so far: {usageUnits?.text(used)}
          </p>
        ) : null
      ) : spend.totalTokens > 0 ? (
        <p
          className="mt-2 text-[11.5px] text-devr-elements-textTertiary"
          title={spend.hasPrice && !spend.priced ? UNPRICED_NOTE : undefined}
        >
          {describeBuildSpend(spend)}
        </p>
      ) : null}

      {props.isLast && !streaming ? <BuildPause parts={parts} {...{ append, model, provider }} /> : null}

      {checkpoint && id && props.onRewind ? (
        <CheckpointRow messageId={id} checkpoint={checkpoint} data={props.checkpointData} onRollback={props.onRewind} />
      ) : null}
    </div>
  );
});
