/*
 * Annotations the chat server streams alongside a reply. The client reads them
 * to show progress, list tool calls and remember which files fed the prompt.
 */

/** Files picked as context for a turn, or the summary that stands in for older history. */
export type ContextAnnotation =
  { type: 'codeContext'; files: string[] } | { type: 'chatSummary'; summary: string; chatId: string };

/** A step is either running or done; there is no failed state, errors arrive as alerts. */
type ProgressState = 'in-progress' | 'complete';

/** One step of server-side work, shown as a row in the progress list. */
export type ProgressAnnotation = {
  type: 'progress';
  label: string;
  order: number;
  status: ProgressState;
  message: string;
};

/** Describes a connector tool the model asked to run, so the UI can label it. */
export type ToolCallAnnotation = {
  type: 'toolCall';
  toolCallId: string;
  toolName: string;
  toolDescription: string;
  serverName: string;
};
