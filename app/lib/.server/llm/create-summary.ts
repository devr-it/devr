import * as ai from 'ai';
import * as contextMessages from './context-messages';
import * as llmUtils from './utils';
import { languageModel } from '~/lib/.server/models';
import * as messageFormat from '~/lib/persistence/messageMigration';
import type * as modelTypes from '~/types/model';
import * as logging from '~/utils/logger';

const log = logging.createScopedLogger('create-summary');

/*
 * Context optimization, step one: a side model folds the chat into a short
 * running summary. The previous turn's summary (carried on the newest reply)
 * is reused, so only the messages after it are sent again.
 */

const SUMMARY_SYSTEM_PROMPT = `You keep the running notes for a software project built through a chat.
Rewrite the notes so they cover the whole conversation so far. Use exactly this outline, filling each
placeholder in braces, and keep every entry short: the notes exist so the work can continue later.

# The app
- Name and purpose: {name}, {what it does in one line}
- Stage: {where the work is now}
- Stack: {languages, frameworks and the dependencies that matter}
- Runtime notes: {anything about where it runs that matters}

# The person
- Latest subject: {what the last messages were about}
- Decided so far: {choices that were made}
- How technical: {their level}
- Style they like: {code and explanation preferences}

# The build
- Working on: {the feature in progress}
- Works / does not work yet: {state of that feature}
- Stuck on: {current problems}
- Lately changed: {the most recent edits}
- What worked: {approaches to keep using}
- What failed: {approaches to avoid}

# Scope
- Done: {features finished}
- Now: {the current focus}
- Later: {features still to build}
- Limits: {constraints that must hold}

# Keep in mind
- Never lose: {technical context that must survive}
- They asked for: {their specific requirements}
- Known bugs: {problems already known}

# Next Actions
- Steps: {what to do next}
- Unanswered: {open questions}

Rules:
- Write only the notes in the outline above, nothing before or after them.
- Add nothing that is not in the conversation.
- Start writing straight away.`;

/**
 * The messages the previous summary does not cover: those after the message
 * it was written at. All of them when there is no summary, or when that
 * message is no longer in the chat.
 */
export function messagesSinceSummary<Message extends { id: string }>(
  messages: readonly Message[],
  summarizedThrough: string | undefined,
): Message[] {
  if (!summarizedThrough) {
    return [...messages];
  }

  const position = messages.findIndex((message) => message.id === summarizedThrough);

  return position === -1 ? [...messages] : messages.slice(position + 1);
}

/** The request sent to the side model: the earlier notes, if any, and the new messages. */
export function summaryPrompt(previousSummary: string | undefined, newMessages: readonly ai.UIMessage[]): string {
  const transcript = newMessages
    .map((entry) => `---\n[${entry.role}] ${messageFormat.getFirstTextPart(entry)}\n---`)
    .join('\n');

  const earlier = previousSummary
    ? `The notes so far, written before the messages below. Treat them as part of the history:\n<old_summary>\n${previousSummary}\n</old_summary>\n\n`
    : '';

  return `${earlier}The conversation${previousSummary ? ' since those notes' : ''}:\n<new_chats>\n${transcript}\n</new_chats>\n\nWrite the notes for the whole conversation so far.`;
}

type SummaryResult = Awaited<ReturnType<typeof ai.generateText>>;

type SummaryRequest = {
  messages: Array<ai.UIMessage>;
  env?: Env;
  apiKeys?: { [provider: string]: string };
  providerSettings?: { [provider: string]: modelTypes.IProviderSetting };

  /** Accepted so callers can pass their shared side-call options; not used here. */
  promptId?: string;
  contextOptimization?: boolean;

  /** Receives the raw side-model result (usage is recorded from it). */
  onFinish?(result: SummaryResult): void;

  /** Overrides the model from the message markers (Auto uses its fast model here). */
  model?: string;
};

export async function createSummary(request: SummaryRequest) {
  const { env: serverEnv, apiKeys, providerSettings } = request;
  const access = { apiKeys, providerSettings, serverEnv };

  const prepared = contextMessages.prepareContextMessages(request.messages);
  const modelName = request.model ?? prepared.currentModel;
  const provider = await contextMessages.resolveContextProvider(prepared.currentProvider, modelName, access, log);

  /*
   * Read the earlier summary from the messages as they arrived: preparing them
   * rebuilds assistant replies as plain text, which drops their data parts.
   */
  const carried = llmUtils.extractCurrentContext(request.messages).summary;
  const previous = carried?.type === 'chatSummary' ? carried : undefined;
  const unsummarized = messagesSinceSummary(prepared.processedMessages, previous?.chatId);

  log.debug('Messages to summarize:', unsummarized.length);

  const result = await ai.generateText({
    model: languageModel(provider.name, modelName, access),
    system: SUMMARY_SYSTEM_PROMPT,
    prompt: summaryPrompt(previous?.summary, unsummarized),
    reasoning: 'none',
  });

  request.onFinish?.(result);

  return result.text;
}
