import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { toolFailure, toolSuccess } from './projectMcp.support';
import type { FileMap } from '~/lib/common/file-tree';
import type { ProjectRuntime } from '~/lib/devr-runtime/types';

/*
 * What every project tool needs to know about the bridge it runs in: which
 * project generation and chat it belongs to, whether those are still the
 * active ones, and the file revisions the model has already seen.
 */

export const PROJECT_CHANGED_DURING = 'Another project was opened while this tool was working.';
export const PROJECT_CHANGED_BEFORE = 'Another project was opened, so this tool did not run.';
export const CHAT_CHANGED_BEFORE = 'Another chat was opened, so this tool did not run.';

export type ToolResult = ReturnType<typeof toolSuccess> | ReturnType<typeof toolFailure>;

export type ToolServer = McpServer;

type Observable<T> = {
  get(): T;
  listen(listener: (state: T) => void): () => void;
};

type Lock = { lockedBy?: string };

/** Operations a tool may request from its host. No editor or UI state is exposed. */
export interface ToolWorkspace {
  projectGeneration: Observable<number>;
  previews: Observable<readonly { ready: boolean }[]>;
  files: { get(): FileMap };
  isFolderLocked(path: string): Lock & { isLocked: boolean };
  isFileLocked(path: string): Lock & { locked: boolean };
  waitForExecutionQueue(): Promise<void>;
  queueProjectMutation<T>(job: () => Promise<T>): Promise<T>;
  createFile(path: string, content: string): Promise<unknown>;
  saveFileContent(path: string, content: string): Promise<unknown>;
  createFolder(path: string): Promise<unknown>;
  deleteFolder(path: string): Promise<unknown>;
  deleteFile(path: string): Promise<unknown>;
  writeToDevrTerminal(text: string): void;
}

interface ProcessObserver {
  resetDevProcesses(): void;
  noteProcessStarted(process: {
    processId: string;
    command: string;
    purpose: 'run' | 'install';
    startedAt: number;
  }): void;
  noteProcessOutput(id: string, chunk: string): void;
  noteProcessStopped(id: string): void;
  noteProcessExit(id: string, code: number): void;
}

export interface ToolHostServices {
  processes?: ProcessObserver;
  workspace: ToolWorkspace;
  runtime(): Promise<ProjectRuntime>;
  chat: Observable<string | undefined>;
}

export interface BridgeScope {
  readonly processes?: ProcessObserver;
  readonly workspace: ToolWorkspace;
  runtime(): Promise<ProjectRuntime>;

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
    throw new DOMException('The tool call was stopped before it began.', 'AbortError');
  }
}
