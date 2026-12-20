import type { UIMessage } from 'ai';
import { ReplyContext } from './ReplyContext';
import type { ReplyUsage } from './assistant-reply';
import { continueBuildPrompt, usageTooltip } from './assistant-reply';
import type { ActOnMessage, ReplyWiring } from './reply-props';
import { BrandGlyph } from '~/components/team/StudioMark';
import WithTooltip from '~/components/ui/Tooltip';
import { createMessage } from '~/lib/common/messages/conversation';
import { budgetPauseFromParts, CONTINUE_BUILD_TEXT, keepGoingMessage } from '~/lib/team/ai-usage';
import { formatUsd } from '~/lib/team/model-prices';

/* The parts of a reply bubble around its content: header line, budget pause card, restored divider. */

/** The quiet divider a reopened project gets instead of a reply bubble. */
export function RestoredDivider() {
  const rule = <span className="h-px flex-1 bg-devr-elements-borderColor" />;

  return (
    <div className="flex w-full items-center gap-3 py-1 text-[11.5px] text-devr-elements-textTertiary">
      {rule}
      <span className="inline-flex items-center gap-1">
        <span className="i-ph:clock-counter-clockwise" /> Restored from the last save
      </span>
      {rule}
    </div>
  );
}

function IconAction({ label, icon, run }: { label: string; icon: string; run: () => void }) {
  return (
    <WithTooltip tooltip={label}>
      <button
        type="button"
        aria-label={label}
        className={`${icon} text-base text-devr-elements-textSecondary transition-colors hover:text-devr-elements-textPrimary`}
        onClick={run}
      />
    </WithTooltip>
  );
}

interface ReplyHeaderProps {
  messageId?: string;
  summary?: string;
  contextFiles?: string[];
  usage?: ReplyUsage;

  /** Rewind is only offered here when no checkpoint row below does it. */
  rewind?: ActOnMessage;
  fork?: ActOnMessage;
}

/** "Devr", the context popover, token count on hover, and rewind / fork. */
export function ReplyHeader({ messageId, summary, contextFiles, usage, rewind, fork }: ReplyHeaderProps) {
  const forThis = (act: ActOnMessage) => () => messageId && act(messageId);
  const hasContext = Boolean(summary) || Boolean(contextFiles?.length);
  const hasActions = Boolean(messageId) && Boolean(rewind || fork);

  return (
    <header className="group/msg mb-1.5 flex items-center gap-2 text-sm text-devr-elements-textSecondary">
      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-devr-elements-textPrimary">
        <BrandGlyph className="h-5 w-5" />
        Devr
      </span>
      {hasContext && <ReplyContext summary={summary} files={contextFiles} />}
      {usage && (
        <span
          title={usageTooltip(usage)}
          className="text-[11px] text-devr-elements-textTertiary opacity-0 transition-opacity group-hover/msg:opacity-100"
        >
          {usage.totalTokens.toLocaleString()} tokens
        </span>
      )}
      {hasActions && (
        <span className="ml-auto flex gap-2 opacity-60 transition-opacity hover:opacity-100">
          {rewind && <IconAction label="Revert to this message" icon="i-ph:arrow-u-up-left" run={forThis(rewind)} />}
          {fork && <IconAction label="Fork chat from this message" icon="i-ph:git-fork" run={forThis(fork)} />}
        </span>
      )}
    </header>
  );
}

type PauseProps = Pick<ReplyWiring, 'append' | 'model' | 'provider'> & {
  parts: readonly unknown[] | undefined;
};

/** Shown under the newest build reply when it stopped at the per-build spending limit. */
export function BuildPause({ parts, append, model, provider }: PauseProps) {
  const pause = budgetPauseFromParts(parts);

  if (!pause) {
    return null;
  }

  const keepGoing = () => {
    const text = continueBuildPrompt(model, provider?.name, CONTINUE_BUILD_TEXT);
    append?.(createMessage({ id: `continue-build-${Date.now()}`, role: 'user', text }) as UIMessage);
  };

  return (
    <aside className="mt-3 flex flex-col gap-3 rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-medium text-devr-elements-textPrimary">
          {keepGoingMessage(pause.amounts?.spent ?? formatUsd(pause.spentUsd))}
        </p>
        <p className="mt-0.5 text-[12.5px] text-devr-elements-textSecondary">
          Builds pause at {pause.amounts?.limit ?? formatUsd(pause.limitUsd)} so you can check the cost. Your work so
          far is saved.
        </p>
      </div>
      {append && (
        <button
          type="button"
          className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-accent-500 px-4 text-[13px] font-medium text-onaccent transition-colors hover:bg-accent-600"
          onClick={keepGoing}
        >
          Continue
        </button>
      )}
    </aside>
  );
}
