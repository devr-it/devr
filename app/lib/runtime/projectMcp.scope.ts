import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { toolFailure, toolSuccess } from './projectMcp.support';

/*
 * What every project tool needs to know about the bridge it runs in: which
 * project generation and chat it belongs to, whether those are still the
 * active ones, and the file revisions the model has already seen.
 */

export const PROJECT_CHANGED_DURING = 'The active project changed before this tool could finish.';
export const PROJECT_CHANGED_BEFORE = 'The active project changed before this tool could start.';
export const CHAT_CHANGED_BEFORE = 'The active chat changed before this tool could start.';

export type ToolResult = ReturnType<typeof toolSuccess> | ReturnType<typeof toolFailure>;

export type ToolServer = McpServer;

export interface BridgeScope {
  /** Project generation the bridge was opened for. */
  readonly generation: number;

  /** The bridge's project and chat are still the ones on screen. */
  live(): boolean;

  /** Throws when the project or chat changed while a tool was working. */
  ensureLive(): void;

  /** Aborts once the bridge is out of date or closed; every wait listens to it. */
  readonly retired: AbortSignal;

  /** Writes to the Devr terminal, but only while the bridge is live. */
  echo(text: string): void;

  /** Remembers (and returns) the revision of `content` for `relative`, as the model now knows it. */
  noteRevision(relative: string, content: string): Promise<string>;

  /** The revision the model last saw for `relative`, if any. */
  seenRevision(relative: string): string | undefined;
}

/** Throws an AbortError when the tool call was cancelled. */
export function stopIfCancelled(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Tool call was cancelled before it started.', 'AbortError');
  }
}
