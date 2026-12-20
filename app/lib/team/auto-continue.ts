import {
  getMessageParts,
  getToolName,
  getToolOutput,
  getToolState,
  type AnyMessage,
} from '~/lib/common/messages/conversation';
import { getAgentLoopProgress, isAutoContinueMessage, taskAnchorIndex } from '~/lib/common/planning/agentLoop';
import { MEMORY_FILE } from '~/lib/team/project-memory';

/*
 * A build must never stop and wait for the person to type "continue". When a
 * run ends at the step cap, or the model ends its turn while the work is
 * still unfinished, the browser sends a hidden continuation turn by itself,
 * at most MAX_AUTO_CONTINUES times per request the person made.
 *
 * "Unfinished" comes from structured state only, never from the wording of
 * the reply: a recorded plan the completion gate has not accepted, or
 * unticked tasks in the devr.md list the AI wrote for this request. The
 * only thing that stops it is the person: a blocker that names what they must
 * provide (build_finish's needsFromPerson), a denied action, or their own
 * new message. A crash in the project is not a blocker.
 */

export const MAX_AUTO_CONTINUES = 2;

/** What the hidden continuation turn tells the AI. It is never shown as a chat bubble. */
export const AUTO_CONTINUE_TEXT =
  'Keep building from where you stopped: follow the recorded plan and the unticked tasks in devr.md and finish the remaining work, then verify it and call build_finish. Do not repeat finished work or start over. An error or crash in the project, starter files included, is yours to fix, not a reason to stop. If you truly cannot go on without something only the person can provide (an answer, a key, an account), call build_finish with outcome blocked and say what in needsFromPerson.';

/** How many automatic continuations the current request has already used. */
export function autoContinuesUsed(messages: AnyMessage[]): number {
  const anchor = taskAnchorIndex(messages);

  return anchor < 0 ? 0 : messages.slice(anchor + 1).filter(isAutoContinueMessage).length;
}

export function shouldAutoContinue(options: {
  messages: AnyMessage[];
  chatMode: 'build' | 'discuss';
  agentMode: boolean;
  aborted?: boolean;
  failed?: boolean;

  /** Unticked tasks in devr.md's "## Tasks" list right now. */
  openTasks?: number;
}): boolean {
  const { messages, chatMode, agentMode, aborted, failed, openTasks = 0 } = options;

  if (chatMode !== 'build' || !agentMode || aborted || failed || messages.at(-1)?.role !== 'assistant') {
    return false;
  }

  if (autoContinuesUsed(messages) >= MAX_AUTO_CONTINUES) {
    return false;
  }

  const progress = getAgentLoopProgress(messages, true);

  // Only a build that is under way (a recorded plan), not waiting on a tool, not waiting on the person.
  if (!progress.plan || progress.pendingProjectCalls || progress.status === 'blocked') {
    return false;
  }

  if (progress.status === 'limited' || progress.status === 'pending') {
    return true;
  }

  // Accepted, yet the task list it wrote for this request still has open items.
  return progress.status === 'ready' && openTasks > 0 && agentWroteMemory(messages);
}

/** True while the last message still has a tool call without a result (running, or waiting for approval). */
export function awaitingTools(message: AnyMessage | undefined): boolean {
  if (!message || message.role !== 'assistant') {
    return false;
  }

  return (getMessageParts(message) ?? []).some((part) => {
    const state = getToolName(part) ? getToolState(part) : undefined;
    return state === 'input-streaming' || state === 'input-available' || state === 'approval-requested';
  });
}

const WRITE_TOOLS = new Set(['workspace_write_file', 'workspace_replace_lines', 'workspace_patch_file']);

/** Whether the AI has saved a file for the current request (the starter's own files do not count). */
export function agentWroteFile(messages: AnyMessage[]): boolean {
  const anchor = taskAnchorIndex(messages);

  return messages.slice(anchor + 1).some(
    (message) =>
      message.role === 'assistant' &&
      (getMessageParts(message) ?? []).some((part) => {
        const name = getToolName(part);
        const output = getToolOutput(part) as Record<string, unknown> | undefined;

        return (
          name !== undefined &&
          WRITE_TOOLS.has(name) &&
          getToolState(part) === 'output-available' &&
          (output?.written === true || output?.patched === true)
        );
      }),
  );
}

/** Whether the AI saved devr.md (its task list) for the current request. */
export function agentWroteMemory(messages: AnyMessage[]): boolean {
  const anchor = taskAnchorIndex(messages);

  return messages.slice(anchor + 1).some(
    (message) =>
      message.role === 'assistant' &&
      (getMessageParts(message) ?? []).some((part) => {
        const name = getToolName(part);
        const output = getToolOutput(part) as Record<string, unknown> | undefined;
        const path = typeof output?.path === 'string' ? output.path : '';

        return (
          name !== undefined &&
          WRITE_TOOLS.has(name) &&
          getToolState(part) === 'output-available' &&
          (output?.written === true || output?.patched === true) &&
          (path === MEMORY_FILE || path.endsWith(`/${MEMORY_FILE}`))
        );
      }),
  );
}
