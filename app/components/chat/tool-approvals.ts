/*
 * Which tool calls are waiting for the person to accept or reject them, and
 * the one line shown under each.
 */
import {
  getMessageParts,
  getToolCallId,
  getToolInput,
  getToolName,
  getToolState,
  type AnyMessage,
} from '~/lib/common/messages/conversation';
import { isServerAgentTool } from '~/lib/common/planning/agentLoop';
import { WORK_DIR } from '~/utils/constants';

export interface PendingApproval {
  id: string;
  name: string;
  input: unknown;
}

/**
 * Tool calls whose input is complete but that have no result yet, in message
 * order. Tools the server runs on its own never wait for approval.
 */
export function pendingApprovals(messages: AnyMessage[]): PendingApproval[] {
  const pending: PendingApproval[] = [];

  for (const message of messages) {
    for (const part of getMessageParts(message) ?? []) {
      const id = getToolCallId(part);
      const name = getToolName(part);

      if (id && name && getToolState(part) === 'input-available' && !isServerAgentTool(name)) {
        pending.push({ id, name, input: getToolInput(part) });
      }
    }
  }

  return pending;
}

const DETAIL_KEYS = ['path', 'query', 'command', 'url'] as const;

function projectRelative(path: string): string {
  if (path === WORK_DIR) {
    return '';
  }

  return path.startsWith(`${WORK_DIR}/`) ? path.slice(WORK_DIR.length + 1) : path;
}

/**
 * What the call will touch, from the first non-empty of path, query, command
 * or url in its input: paths relative to the project, commands after `$ `.
 */
export function approvalDetail(name: string, input: unknown): string | undefined {
  if (!input || typeof input !== 'object') {
    return undefined;
  }

  const fields = input as Record<string, unknown>;

  for (const key of DETAIL_KEYS) {
    const value = fields[key];
    const detail = typeof value === 'string' ? (key === 'path' ? projectRelative(value) : value) : '';

    if (detail) {
      return name === 'workspace_run_command' ? `$ ${detail}` : detail;
    }
  }

  return undefined;
}
