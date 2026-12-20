import type { UIMessage } from 'ai';
import { isProjectTool } from './useChatToolOutput';
import { getMessageParts, getMessageText, getToolName, type AnyMessage } from '~/lib/common/messages/conversation';
import { briefStackSchema, DEFAULT_STACK, type BriefStack } from '~/lib/team/brief';
import type { ProgressAnnotation } from '~/types/context';

/*
 * Decisions the live chat makes between turns, kept apart from React so each
 * rule has a node spec: progress labels, setup-step detection, the hand-off
 * text for starters, the product brief exchange and the composer's height.
 */

/** A starter's imported files, and the install/start steps that follow them. */
export const STARTER_FILES_TAG = '<devrArtifact id="imported-files"';
export const STARTER_SETUP_TAG = '<devrArtifact id="project-setup"';

/** Message ids of a plan card's "Build it" quick action. */
export const BUILD_PLAN_ID_PREFIX = 'quick-action-implement-';

/** localStorage key the zip import leaves behind: a follow-up prompt for the composer. */
export const ZIP_FOLLOW_UP_KEY = 'devr_zip_autorun';

/** Quiet period after a build turn before Devr treats it as over; late tool results may still land. */
export const SETTLE_AFTER_TURN_MS = 1500;

export const COMPOSER_MIN_PX = 76;

/** The composer may grow taller once there is a conversation above it. */
export const composerCap = (started: boolean) => (started ? 400 : 200);

/** Height style for a textarea whose content is `contentPx` tall. */
export function composerHeight(contentPx: number, capPx: number) {
  return {
    height: `${Math.min(contentPx, capPx)}px`,
    overflowY: contentPx > capPx ? 'auto' : 'hidden',
  } as const;
}

/** Replaces any earlier progress line with the same label; ignores other data parts. */
export function mergeProgress(current: ProgressAnnotation[], data: unknown): ProgressAnnotation[] | null {
  const candidate = data as Partial<ProgressAnnotation> | undefined;

  if (candidate?.type !== 'progress' || typeof candidate.label !== 'string') {
    return null;
  }

  const kept = current.filter((line) => line.label !== candidate.label);

  return [...kept, candidate as ProgressAnnotation];
}

export const includesTag = (messages: readonly UIMessage[], tag: string) =>
  messages.some((message) => getMessageText(message).includes(tag));

/**
 * A first answer in a blank start (no agent loop, no project tools) may leave
 * out how to install and start the app. Returns the conversation to inspect
 * when Devr should work those steps out itself, otherwise null.
 */
export function conversationNeedingSetup(
  history: readonly UIMessage[],
  finished: UIMessage,
  agentLoop: boolean,
): UIMessage[] | null {
  if (agentLoop) {
    return null;
  }

  const conversation = history.some((message) => message.id === finished.id) ? [...history] : [...history, finished];

  if (conversation.filter((message) => message.role === 'user').length !== 1) {
    return null;
  }

  const toolsUsed = conversation.some((message) =>
    (getMessageParts(message) ?? []).some((part) => {
      const tool = getToolName(part);
      return tool !== undefined && isProjectTool(tool);
    }),
  );

  const stepsWritten = /<devrAction\s+type=["'](?:shell|start)["']/.test(getMessageText(finished));

  return toolsUsed || stepsWritten ? null : conversation;
}

/** Text files of the project, for command detection. */
export function textFiles(files: Record<string, { type?: string; content?: string } | undefined>) {
  const out: { path: string; content: string }[] = [];

  for (const [path, entry] of Object.entries(files)) {
    if (entry?.type === 'file') {
      out.push({ path, content: entry.content ?? '' });
    }
  }

  return out;
}

/** What the person sees when a starter could not be fetched. */
export function starterFallbackNotice(reason?: string) {
  const lead = reason?.includes('rate limit')
    ? 'Rate limit exceeded. Skipping starter template'
    : 'Failed to import starter template';

  return `${lead}\n Continuing with blank template`;
}

/** The hidden request that follows a starter's files: shape them to what was asked. */
export function starterHandoff(starterNote: string, ask: { original: string } | { plan: string }) {
  if ('plan' in ask) {
    return `${starterNote}\n\nBuild the plan agreed above. ${ask.plan}`;
  }

  return `${starterNote}\n\nOriginal request:\n${ask.original}`;
}

export interface ProductBrief {
  title: string;
  markdown: string;
  stack: BriefStack;
}

export function briefRequestBody(request: string, model: string, providerName: string, timeZone: string) {
  return JSON.stringify({ request: request.slice(0, 20_000), model, provider: { name: providerName }, timeZone });
}

/** Reads the /api/brief answer; an unknown stack falls back to the default one. */
export function readBrief(payload: unknown): ProductBrief | null {
  const brief = (payload as { brief?: ProductBrief | null } | null)?.brief;

  if (!brief) {
    return null;
  }

  return { ...brief, stack: briefStackSchema.catch(DEFAULT_STACK).parse(brief.stack) };
}

/** Team mode: asks the server to grow a rough first request into a product brief. Null on any failure. */
export async function requestProductBrief(request: string, model: string, providerName: string, timeZone: string) {
  try {
    const answer = await fetch('/api/brief', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: briefRequestBody(request, model, providerName, timeZone),
      signal: AbortSignal.timeout(30_000),
    });

    return readBrief(await answer.json());
  } catch {
    return null;
  }
}

/** Assistant replies carry the parser's display text; user messages go as they are. */
export function withDisplayText<T extends UIMessage>(messages: readonly T[], parsed: Record<number, string>) {
  return messages.map((message, position) =>
    message.role === 'user' ? message : { ...message, parsedContent: parsed[position] || '' },
  );
}

/** Turns stored messages into the AI SDK's message type. */
export const asChatMessage = (message: AnyMessage) => message as unknown as UIMessage;
