import * as aiSdk from 'ai';
import {
  chooseModel,
  preferenceFrom,
  routeOverrides,
  workspaceAvailability,
  type MainTask,
  type ModelChoice,
  type Reasoning,
  type RouteSignals,
} from './routing';
import { isKnownProvider, languageModel } from '~/lib/.server/models';
import { getFirstTextPart, getMessageParts, type AnyMessage } from '~/lib/common/messages/conversation';
import { isAutoContinueMessage, taskAnchorIndex } from '~/lib/common/planning/agentLoop';
import { AUTO_MODEL, autoModeOf, friendlyModelName } from '~/lib/team/model-catalog';
import { MAX_AUTO_SKILLS, parseSkillPicks, skillCatalogue, type SkillCandidate } from '~/lib/team/skill-catalogue';
import * as markers from '~/utils/constants';
import * as logging from '~/utils/logger';

/*
 * The chat side of routing: for one chat request, which model builds, which
 * small model does the side work (summaries, picking files), how hard the
 * model thinks, and which team skills apply. The model decision itself lives
 * in routing.ts and uses structured signals only.
 */

const log = logging.createScopedLogger('router');

type Env = Record<string, string | undefined>;
type ChatMessage = aiSdk.UIMessage;

/** Server env plus the browser-supplied keys, shared by every call that may reach a provider. */
type ProviderAccess = { env: Env; apiKeys?: Record<string, string> };

export type { Reasoning } from './routing';

export interface RoutePlan {
  /** The person picked Auto, Best quality or Fast. */
  auto: boolean;
  task: MainTask;

  /** The model for the main request, when routed. */
  main: ModelChoice | null;

  /** The small model for side work in this request, when routed. */
  fast: ModelChoice | null;
  reasoning?: Reasoning;
  skills: { id: string; name: string; why: string }[];
}

/* ---------- message helpers ---------- */

function lastUser(messages: ChatMessage[]) {
  return messages.findLast((entry) => entry.role === 'user');
}

/** The [Model: …] marker of the newest user message. */
export function requestedModel(messages: ChatMessage[]): { model?: string; provider?: string } {
  const newest = lastUser(messages);
  const head = newest ? getFirstTextPart(newest) : '';
  const [, model] = head.match(markers.MODEL_REGEX) ?? [];
  const [, provider] = head.match(markers.PROVIDER_REGEX) ?? [];

  return { model, provider };
}

export function isAutoRequest(messages: ChatMessage[]) {
  return autoModeOf(requestedModel(messages).model) !== null;
}

/** The user's words, without the model and provider markers. */
export function userText(message: ChatMessage) {
  const lines: string[] = [];

  for (const part of getMessageParts(message) ?? []) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      lines.push(part.text);
    }
  }

  return lines
    .join('\n')
    .replace(markers.MODEL_REGEX, '')
    .replace(/\[Provider: [^\]]*\]\n\n/, '')
    .trim();
}

const AUTO_MARKER = /^\[Model: (auto|auto-quality|auto-fast)\]\n\n(?:\[Provider: [^\]]*\]\n\n)?/;

/** Rewrites every Auto marker so the rest of the pipeline sees a real model and provider. */
const AUTO_HEADER = `[Model: ${AUTO_MODEL}]\n\n`;
const ANY_MODEL_MARKER = /^\[Model: [^\]]*\]\n\n(?:\[Provider: [^\]]*\]\n\n)?/;

/**
 * Every person message asks for Auto, whatever model or service the client named: for a server
 * where the platform picks the model (Devr Cloud), so a hand-made request cannot choose one.
 */
export function forceAutoModel<T extends ChatMessage>(messages: T[]): T[] {
  const swap = (text: string) => (ANY_MODEL_MARKER.test(text) ? text.replace(ANY_MODEL_MARKER, AUTO_HEADER) : text);

  const routed = messages.map((message) => {
    if (message.role !== 'user') {
      return message;
    }

    const next = { ...message } as T & { content?: unknown };
    next.parts = message.parts?.map((part) => (part.type === 'text' ? { ...part, text: swap(part.text) } : part));

    if (typeof next.content === 'string') {
      next.content = swap(next.content);
    }

    return next;
  });

  // A newest message that names no model would fall back to a default one, so it is given Auto.
  const newest = routed.findLastIndex((message) => message.role === 'user');

  if (newest >= 0 && requestedModel(routed).model !== AUTO_MODEL) {
    const message = routed[newest];
    const parts = [...(message.parts ?? [])];
    const first = parts.findIndex((part) => part.type === 'text');

    if (first >= 0) {
      const part = parts[first] as { type: 'text'; text: string };
      parts[first] = { ...part, text: `${AUTO_HEADER}${part.text}` };
    } else {
      parts.unshift({ type: 'text', text: AUTO_HEADER });
    }

    routed[newest] = { ...message, parts };
  }

  return routed;
}

export function applyModel<T extends ChatMessage>(messages: T[], model: string, provider?: string): T[] {
  const swap = (text: string) =>
    AUTO_MARKER.test(text)
      ? text.replace(AUTO_MARKER, (match) => {
          const keptProvider = provider ?? match.match(/\[Provider: ([^\]]*)\]/)?.[1];
          return `[Model: ${model}]\n\n${keptProvider ? `[Provider: ${keptProvider}]\n\n` : ''}`;
        })
      : text;

  return messages.map((message) => {
    if (message.role !== 'user') {
      return message;
    }

    const next = { ...message } as T & { content?: unknown };
    next.parts = message.parts?.map((part) => (part.type === 'text' ? { ...part, text: swap(part.text) } : part));

    if (typeof next.content === 'string') {
      next.content = swap(next.content);
    }

    return next;
  });
}

/** The previous reply ended in Plan mode with a plan the person may now approve. */
function lastAssistantHasPlan(messages: ChatMessage[]) {
  const assistant = [...messages].reverse().find((message) => message.role === 'assistant');
  const text = assistant ? (getMessageParts(assistant) ?? []).map((part) => String(part?.text ?? '')).join('\n') : '';

  return /^##\s+The Plan\b/im.test(text);
}

/* ---------- skills: the fast model picks from the whole library ---------- */

/** How long the skill pick may take before the build goes on without up-front skills. */
export const SKILL_PICK_TIMEOUT_MS = 4000;

/** The instruction for the routing model: the request, the stack and the catalogue. */
export function skillPickPrompt(text: string, catalogue: string, stack?: string) {
  return `You choose which of a team's skills an AI app builder should follow for one request. A skill is a set of instructions for one kind of work. Read the request and pick the skills whose descriptions fit the work it needs, up to ${MAX_AUTO_SKILLS}, most useful first. Pick none when no skill clearly fits. Reply with JSON only.
${stack ? `\nProject stack: ${stack}\n` : ''}
Request:
"""
${text.slice(0, 3000)}
"""

Skills:
${catalogue}

Format: {"skills": [numbers]}`;
}

/** Receives what the skill pick used, and on which model. */
export type SideUsageHook = (call: ModelChoice, usage: aiSdk.LanguageModelUsage) => void;

export type SkillAsker = (
  options: ProviderAccess & {
    onUsage?: SideUsageHook;
    fast: ModelChoice;
    text: string;
    stack?: string;
    skills: SkillCandidate[];
  },
) => Promise<string[] | null>;

/** One fast-model call: the skill ids it picked, or null when it could not answer. */
export const askForSkills: SkillAsker = async ({ env, apiKeys, fast, text, stack, skills, onUsage }) => {
  const provider = isKnownProvider(fast.provider) ? fast.provider : undefined;
  const { text: catalogue, listed } = skillCatalogue(skills);

  if (!provider || listed.length === 0) {
    return null;
  }

  try {
    const model = languageModel(provider, fast.model, { serverEnv: env as unknown as globalThis.Env, apiKeys });

    const reply = await aiSdk.generateText({
      model,
      prompt: skillPickPrompt(text, catalogue, stack),
      maxOutputTokens: 200,
      reasoning: 'low',
      abortSignal: AbortSignal.timeout(SKILL_PICK_TIMEOUT_MS),
    });

    if (reply.usage) {
      onUsage?.(fast, reply.usage);
    }

    return parseSkillPicks(reply.text, listed);
  } catch (failure) {
    log.debug('Skill pick skipped', failure instanceof Error ? failure.message : failure);
    return null;
  }
};

/*
 * The skill picks for a request, kept per person's message. A build sends one
 * request per tool step (dozens per build); asking the fast model again on
 * each one added a model round trip before every step, and a different answer
 * would change the system prompt and cost the prompt cache.
 */
const SKILL_MEMO_LIMIT = 200;
const skillMemo = new Map<string, string[] | null>();

function memoKey(text: string, skills: SkillCandidate[]) {
  return `${text}\u0000${skills
    .map((skill) => skill.id)
    .sort()
    .join(',')}`;
}

export function clearSkillMemo() {
  skillMemo.clear();
}

/**
 * Up to MAX_AUTO_SKILLS skills for the request, chosen by the fast model from
 * the whole library. No fast model, a failed call or a timeout picks none: the
 * builder can still load any skill itself with use_skill.
 */
export async function pickSkills(
  options: ProviderAccess & {
    fast: ModelChoice | null;
    text: string;
    stack?: string;
    skills: SkillCandidate[];
    ask?: SkillAsker;
    onUsage?: SideUsageHook;
  },
): Promise<SkillCandidate[]> {
  const { fast, text, skills, ask = askForSkills } = options;

  if (!fast || skills.length === 0 || !text.trim()) {
    return [];
  }

  const key = memoKey(text, skills);

  let answer = skillMemo.get(key);

  if (answer === undefined) {
    answer = await ask({ ...options, fast });

    if (skillMemo.size >= SKILL_MEMO_LIMIT) {
      skillMemo.delete(skillMemo.keys().next().value!);
    }

    skillMemo.set(key, answer);
  }

  return (answer ?? [])
    .map((id) => skills.find((skill) => skill.id === id))
    .filter((skill): skill is SkillCandidate => Boolean(skill))
    .slice(0, MAX_AUTO_SKILLS);
}

/* ---------- entry point ---------- */

export function chatTask(options: {
  chatMode: 'build' | 'discuss';
  autoFixAttempt?: number;
  starterBuild?: boolean;
  messages: ChatMessage[];

  /** The build has recorded its plan (build_plan) for the current request. */
  planned?: boolean;
}): { task: MainTask; signals: RouteSignals } {
  const { chatMode, autoFixAttempt, starterBuild, messages, planned } = options;

  if (chatMode === 'discuss') {
    return { task: 'plan', signals: {} };
  }

  if (autoFixAttempt && autoFixAttempt > 0) {
    return { task: 'fix', signals: { fixAttempt: autoFixAttempt } };
  }

  // An automatic continuation is the same build, not a new turn.
  const userTurns = messages.filter(
    (message) => message.role === 'user' && !isAutoContinueMessage(message as AnyMessage),
  ).length;

  return {
    task: 'build',
    signals: {
      firstBuild: Boolean(starterBuild) || userTurns <= 1,
      afterPlan: lastAssistantHasPlan(messages),
      ...(planned ? { planned } : {}),
    },
  };
}

/** Everything planRoute needs: the task facts, provider access, and the skill library. */
type RouteRequest = Parameters<typeof chatTask>[0] &
  ProviderAccess & {
    stack?: string;

    /** Team skills to choose from; the ones the person attached are always kept by the caller. */
    skills: SkillCandidate[];

    /** False when the person picked skills themselves: then none are picked automatically. */
    pickSkills?: boolean;

    /** Hears what picking skills used, to charge it with the request. */
    onUsage?: SideUsageHook;

    /** Leave the skill pick out when this says the model can't be used (e.g. it has no known price). */
    allowModel?: (choice: ModelChoice) => boolean;
  };

export async function planRoute(options: RouteRequest): Promise<RoutePlan> {
  const { messages, env, apiKeys, skills, stack } = options;

  // Skills follow the person's own request, not an automatic continuation, so they stay the same for the whole build.
  const anchor = messages[taskAnchorIndex(messages as AnyMessage[])] ?? lastUser(messages);
  const text = anchor ? userText(anchor) : '';
  const picked = requestedModel(messages);
  const auto = autoModeOf(picked.model) !== null;
  const { task, signals } = chatTask(options);

  const available = await workspaceAvailability(env, apiKeys);
  const preference = preferenceFrom(picked.model, picked.provider);
  const overrides = routeOverrides(env);
  const main = auto ? chooseModel(task, available, preference, signals, overrides) : null;
  const fast = chooseModel('context', available, preference, {}, overrides);

  const skillPicks =
    options.pickSkills === false
      ? []
      : await pickSkills({
          env,
          apiKeys,
          fast: fast && (options.allowModel?.(fast) ?? true) ? fast : null,
          text,
          stack: stack && stack !== 'auto' ? stack : undefined,
          skills,
          onUsage: options.onUsage,
        });

  return {
    auto,
    task,
    main,
    fast: auto ? fast : null,
    reasoning: main?.reasoning,
    skills: skillPicks.map(({ id, name }) => ({ id, name, why: 'picked for this request' })),
  };
}

export function describeRoute(plan: RoutePlan) {
  if (!plan.main) {
    return 'Auto could not find a model; using your selection';
  }

  return `Auto picked ${friendlyModelName(plan.main.model)}: ${plan.main.reason}`;
}
