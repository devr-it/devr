import type { UIMessage } from 'ai';
import type { ProviderInfo } from '~/types/model';

/** Discuss answers and plans; build changes the project. */
export type ConversationMode = 'discuss' | 'build';

/** The answer the person gives a tool call that waits on them (an approval, a choice). */
export type ToolAnswer = { tool: string; toolCallId: string; output: unknown };

/** Hands a message id to whoever acts on it (rewind, fork). */
export type ActOnMessage = (id: string) => void;

/**
 * What the transcript passes through to each reply unchanged: how to send a
 * follow-up, the conversation mode, the model in use and where tool answers go.
 */
export type ReplyWiring = {
  append?: (followUp: UIMessage) => void;
  chatMode?: ConversationMode;
  setChatMode?: (next: ConversationMode) => void;
  model?: string;
  provider?: ProviderInfo;
  addToolResult: (answer: ToolAnswer) => void;
};
