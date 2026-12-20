import { explorationSummary, isExplorationTool, pendingIcon, timelineText } from './tool-timeline';
import { getToolDisplayState } from './toolActivity';
import {
  getToolCallId,
  getToolName,
  getToolState,
  isToolCallPart,
  isToolResultPart,
  type AnyPart,
} from '~/lib/common/messages/conversation';
import { isServerAgentTool } from '~/lib/common/planning/agentLoop';

/*
 * Lays an assistant reply out as timeline entries: prose blocks, single tool
 * rows, and one folded "Explored …" group that gathers every read, listing and
 * search, placed where the first of them happened.
 */

export type TimelineEntry =
  | { kind: 'prose'; key: string; markdown: string }
  | { kind: 'step'; key: string; part: AnyPart }
  | { kind: 'explored'; key: string; summary: string; parts: AnyPart[] };

export const isToolPart = (part: AnyPart) => isToolCallPart(part) || isToolResultPart(part);

const toolNameOf = (part: AnyPart) => getToolName(part) ?? '';

export function timelineEntries(parts: AnyPart[]): TimelineEntry[] {
  const exploring = parts.filter((part) => isToolPart(part) && isExplorationTool(toolNameOf(part)));
  const entries: TimelineEntry[] = [];

  let groupPlaced = false;

  parts.forEach((part, position) => {
    if (part?.type === 'text' && typeof part.text === 'string') {
      const markdown = timelineText(part.text);

      if (markdown.trim()) {
        entries.push({ kind: 'prose', key: 'text-' + position, markdown });
      }

      return;
    }

    if (!isToolPart(part)) {
      return;
    }

    if (!isExplorationTool(toolNameOf(part))) {
      entries.push({ kind: 'step', key: getToolCallId(part) ?? String(position), part });
      return;
    }

    if (!groupPlaced) {
      groupPlaced = true;
      entries.push({
        kind: 'explored',
        key: 'explored-' + getToolCallId(exploring[0]),
        summary: explorationSummary(exploring.map(toolNameOf)),
        parts: exploring,
      });
    }
  });

  return entries;
}

/** Icon class for a tool row, from finished to waiting. */
export function stepIcon(part: AnyPart, approvedAndRunning: boolean): string {
  switch (getToolDisplayState(part)) {
    case 'output-available':
      return 'i-ph:check-circle-fill text-green-500';
    case 'output-error':
      return 'i-ph:x-circle-fill text-red-500';
    case 'process-running':
      return 'i-ph:play text-blue-500';
  }

  if (approvedAndRunning || getToolState(part) === 'input-streaming') {
    return 'i-svg-spinners:90-ring-with-bg';
  }

  return pendingIcon(toolNameOf(part));
}

/** True when the person has to approve this call before it runs. */
export function needsApproval(part: AnyPart, fullAccess: boolean): boolean {
  if (fullAccess || getToolState(part) !== 'input-available') {
    return false;
  }

  return !isServerAgentTool(toolNameOf(part));
}

/** Calls that full access should approve now, skipping ones handled before. */
export function callsToApprove(parts: AnyPart[], handled: ReadonlySet<string>): { tool: string; toolCallId: string }[] {
  const out: { tool: string; toolCallId: string }[] = [];

  for (const part of parts) {
    if (!isToolCallPart(part) || getToolState(part) !== 'input-available') {
      continue;
    }

    const toolCallId = getToolCallId(part);
    const tool = getToolName(part);

    if (toolCallId && tool && !isServerAgentTool(tool) && !handled.has(toolCallId)) {
      out.push({ tool, toolCallId });
    }
  }

  return out;
}

/** Ids of calls still waiting for a result. */
export function openCallIds(parts: AnyPart[]): Set<string | undefined> {
  return new Set(parts.filter(isToolCallPart).map((part) => getToolCallId(part)));
}
