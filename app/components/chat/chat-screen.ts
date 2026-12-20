import type { UIMessage } from 'ai';
import type { RefObject, UIEvent } from 'react';
import type { DisplayMessage } from './Messages.client';
import type { ChatMode } from './chat-request';
import type { ElementInfo } from '~/components/workbench/Inspector';
import type { ActionAlert, LlmErrorAlertType } from '~/types/actions';
import type { ProgressAnnotation } from '~/types/context';
import type { DesignScheme } from '~/types/design-scheme';
import type { ProviderInfo } from '~/types/model';

/*
 * What the live chat hands the chat screen. The screen renders without one
 * too (the server fallback and the landing page while a chat loads): then
 * the composer is read-only and nothing can be sent.
 */

export type ToolAnswer = { tool: string; toolCallId: string; output: unknown };

export interface ComposerSession {
  field: RefObject<HTMLTextAreaElement | null>;
  text: string;
  type(value: string): void;
  files: File[];
  setFiles(files: File[]): void;
  images: string[];
  setImages(images: string[]): void;
  element: ElementInfo | null;
  setElement(element: ElementInfo | null): void;
}

/** The "Improve prompt" helper. */
export interface PromptHelper {
  improving: boolean;
  improved: boolean;
  improve(): void;
  undo(): void;
  dismiss(): void;
}

export interface ModelSession {
  model: string;
  setModel(model: string): void;
  provider: ProviderInfo;
  setProvider(provider: ProviderInfo): void;
  providers: ProviderInfo[];
}

export interface ModeSession {
  chat: ChatMode;
  setChat(mode: ChatMode): void;
  agent: boolean;
  setAgent(on: boolean): void;
  design: DesignScheme;
  setDesign(scheme: DesignScheme): void;
}

export interface ProblemSession {
  action?: ActionAlert;

  /** Auto-fix status shown on the error card in Auto-accept mode. */
  autoNote?: string;
  clearAction(): void;
  llm?: LlmErrorAlertType;
  clearLlm(): void;
}

export interface ChatSession {
  streaming: boolean;
  onStreamingChange?(streaming: boolean): void;
  messages: DisplayMessage[];
  archived: UIMessage[];
  progress: ProgressAnnotation[];
  send(event: UIEvent, text?: string): void;
  stop(): void;
  append(message: UIMessage): void;
  answerTool(answer: ToolAnswer): void;
  importChat?(description: string, messages: UIMessage[]): Promise<void>;
  exportChat?(id?: string, format?: 'json' | 'markdown'): void;
  composer: ComposerSession;
  helper: PromptHelper;
  models: ModelSession;
  modes: ModeSession;
  problems: ProblemSession;
}
