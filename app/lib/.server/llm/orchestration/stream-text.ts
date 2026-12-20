import { streamText as sdkStreamText, type LanguageModelUsage, type ModelMessage, type UIMessage } from 'ai';
import * as agentStream from './agent-stream';
import { cachedStepPreparation, type ForwardedStepSettings, type StepInput } from './step-preparation';
import type { StepTimer } from './step-timing';
import * as apiErrors from '~/lib/.server/api/errors';
import { prepareConversation } from '~/lib/.server/llm/context/conversation';
import { freezeTurnContext, turnKeyFor } from '~/lib/.server/llm/context/turn-context';
import { completionTokenLimit, modelCallSettings } from '~/lib/.server/llm/inference/model-call';
import * as modelMessagesModule from '~/lib/.server/llm/inference/model-messages';
import { chatPromptSections } from '~/lib/.server/llm/prompts/chat-prompt';
import {
  buildInstructions,
  cacheProviderOptions,
  cacheStrategy,
  historyEnd,
  logCacheUsage,
  markMessages,
  mergeProviderOptions,
  sortTools,
} from '~/lib/.server/llm/prompts/prompt-cache';
import { teamQualityRulesEnabled } from '~/lib/.server/llm/prompts/team-prompts';
import { findModel, languageModel, providerModels, resolveProvider } from '~/lib/.server/models';
import type { FileMap } from '~/lib/common/file-tree';
import type { BuildRuntime } from '~/lib/common/prompts/build-sections';
import type { ModelInfo } from '~/lib/models/types';
import type * as designTypes from '~/types/design-scheme';
import type * as modelTypes from '~/types/model';
import * as logging from '~/utils/logger';

/*
 * One model call for the chat (and for side calls such as the prompt
 * improver): picks the model, assembles the cached system prompt, cleans the
 * conversation and starts the SDK stream with Devr's step, chunk and error
 * hooks around the caller's own.
 */

export type Messages = Array<UIMessage>;

type SdkOptions = Parameters<typeof sdkStreamText>[0];

/*
 * Everything the SDK call accepts except the prompt fields, which this module
 * owns. The SDK types `prompt` and `messages` as either-or; an Omit<> over the
 * whole parameter type would flatten that union, so the prompt keys are
 * dropped here and the rest keeps following the installed SDK version.
 */
type DerivedStreamOptions = Omit<SdkOptions, 'model' | 'messages' | 'prompt' | 'instructions' | 'system'>;

/** What Devr adds on top of the SDK's own call options. */
type DevrCallExtras = {
  /** The already-converted conversation. */
  messages: Array<ModelMessage>;

  /** Extra stable instructions, added after the mode's prompt. */
  system?: string;

  /**
   * Hook fired when a step that had to call a tool is asked again, with what the
   * discarded reply used (see withAgentToolCallRecovery).
   */
  onToolCallRetry?(discarded?: Partial<LanguageModelUsage>): void;
};

export type StreamingOptions = DerivedStreamOptions & DevrCallExtras;

/** The caller's options: the conversation itself comes in through `messages`. */
type CallerOptions = Omit<StreamingOptions, 'messages'>;

type Credentials = {
  env?: Env;
  apiKeys?: { [provider: string]: string };
  providerSettings?: { [provider: string]: modelTypes.IProviderSetting };
};

/** Pin the model or service instead of reading them from the message markers. */
type ModelPin = { model?: string; provider?: string };

/** What the prompt may include about the project. */
type ProjectContext = {
  files?: FileMap;
  promptId?: string;
  summary?: string;
  contextFiles?: FileMap;

  /** Narrow the prompt to the relevant files (and a summary of older history). */
  contextOptimization?: boolean;

  /** Where the recent messages start when the summary replaces older history. */
  messageSliceId?: Messages['length'];
};

type ChatMode = 'discuss' | 'build';

type ModeSettings = {
  chatMode?: ChatMode;

  /** The step-by-step agent workflow is on. */
  agentMode?: boolean;
  designScheme?: designTypes.DesignScheme;

  /** Where the project runs (browser runtime or a Devr Sandbox). */
  runtime?: BuildRuntime;
};

export type StreamTextProps = Credentials &
  ModelPin &
  ProjectContext &
  ModeSettings & {
    /** The conversation; ids are not needed here. */
    messages: Array<Omit<UIMessage, 'id'>>;

    /** Everything but the prompt, which this module builds from `messages`. */
    options?: CallerOptions;

    /** Team library section (design system + skills), built server-side from DB items. */
    teamGuidance?: string;

    /**
     * Context that changes often, such as today's date and time. It goes after
     * every cached part of the prompt so it never costs the cache.
     */
    volatileGuidance?: string;

    /** A short label for the cache log line (e.g. "chat"). */
    cacheScope?: string;

    /** Per-step timing for the [timing] log lines. */
    timer?: StepTimer;
  };

const log = logging.createScopedLogger('stream-text');

/** Chunks that mean the model is producing output. */
const OUTPUT_CHUNKS = new Set(['text-delta', 'reasoning-delta', 'tool-input-start']);
const FIRST_TOKEN_CHUNKS = new Set(['text-delta', 'reasoning-delta', 'tool-input-delta']);

/** The model asked for, or the service's first model when it does not offer that one. */
async function resolveModel(
  serviceName: string,
  modelName: string,
  access: Parameters<typeof findModel>[2],
): Promise<ModelInfo> {
  const exact = await findModel(serviceName, modelName, access);

  if (exact) {
    return exact;
  }

  const offered = await providerModels(serviceName, access);

  if (offered.length === 0) {
    throw new Error(`No models found for provider ${serviceName}`);
  }

  log.warn(`Model [${modelName}] is not offered by [${serviceName}]; using ${offered[0].name} instead.`);

  return offered[0];
}

export async function streamText(props: StreamTextProps) {
  const { options = {}, chatMode, timer } = props;

  const conversation = prepareConversation(props.messages, { model: props.model, provider: props.provider });
  const access = { apiKeys: props.apiKeys, providerSettings: props.providerSettings, serverEnv: props.env };
  const provider = resolveProvider(conversation.provider);
  const model = await resolveModel(provider.name, conversation.model, access);
  const maxOutputTokens = completionTokenLimit(model);

  const settings = modelCallSettings(model.name, options as Record<string, unknown>);

  // `messages` and `system` are built here; onToolCallRetry is Devr's hook, not an SDK option.
  const {
    messages: _ignoredMessages,
    system: callerInstructions,
    onToolCallRetry,
    prepareStep: callerPrepareStep,
    onStepEnd: callerOnStepEnd,
    onChunk: callerOnChunk,
    onError: callerOnError,
    tools,
    providerOptions: callerProviderOptions,
    ...passThrough
  } = settings.options as Omit<StreamingOptions, 'messages'> & { messages?: unknown };

  const teamRules = teamQualityRulesEnabled(props.env);

  const sections = chatPromptSections({
    chatMode,
    promptId: props.promptId,
    designScheme: props.designScheme,
    runtime: props.runtime,
    projectTools: chatMode === 'build' && Boolean(tools?.workspace_read_file),
    agentWorkflow: chatMode === 'build' && Boolean(props.agentMode) && !callerPrepareStep,
    teamRules,
    instructions: callerInstructions,
    teamGuidance: props.teamGuidance,
    files: props.files,
    contextFiles: props.contextFiles,
    contextOptimization: props.contextOptimization,
    summary: props.summary,
  });

  const conversationMessages = sections.useSummaryForHistory
    ? conversation.messages.slice(props.messageSliceId ?? 0)
    : conversation.messages;

  /*
   * Prompt caching: stable rules first, then long-lived context, then the
   * volatile date and time, each in its own system block, with breakpoints
   * where the provider takes them. The context is frozen for the turn so
   * every step of one request sends the same prefix. See prompt-cache.ts.
   */
  const strategy = cacheStrategy(provider.name, model.name);
  const turnKey = turnKeyFor(`${chatMode ?? 'call'}:${provider.name}:${model.name}`, conversationMessages);
  const turnContext = freezeTurnContext(turnKey, { context: sections.context, volatile: props.volatileGuidance });
  const system = buildInstructions({ stable: sections.stable, ...turnContext }, strategy);

  const modelMessages = await modelMessagesModule.prepareModelMessages(conversationMessages as unknown as UIMessage[]);
  const historyIndex = historyEnd(modelMessages);
  const cacheScope = props.cacheScope ?? chatMode ?? 'call';
  const cacheLabel = `${cacheScope} ${provider.name}/${model.name}`;

  const callModel = agentStream.configureAgentStream(
    languageModel(provider.name, model.name, access),
    passThrough.streamRetries !== undefined,
    onToolCallRetry,
  );

  let firstTokenClock = import.meta.env.DEV ? performance.now() : undefined;

  const prepareStep = cachedStepPreparation({
    forward: callerPrepareStep as
      ((step: StepInput) => ForwardedStepSettings | undefined | Promise<ForwardedStepSettings | undefined>) | undefined,
    strategy,
    historyIndex,
    modelName: model.name,
    onStepStart: () => timer?.stepStarted(),
  });

  log.info(
    `Model call: ${JSON.stringify({
      model: model.name,
      service: provider.name,
      reasoning: settings.reasoning,
      maxOutputTokens,
      toolCount: Object.keys(tools ?? {}).length,
      optionKeys: Object.keys(settings.options),
    })}`,
  );

  return sdkStreamText({
    ...passThrough,
    model: callModel,
    system,

    // Claude takes the agent's step guidance as a short-lived system message after the conversation.
    allowSystemInMessages: strategy === 'anthropic',
    maxOutputTokens,
    messages: markMessages(modelMessages, strategy, historyIndex),
    ...(tools ? { tools: sortTools(tools) } : {}),
    providerOptions: mergeProviderOptions(
      callerProviderOptions as Record<string, Record<string, unknown>> | undefined,
      cacheProviderOptions(strategy, sections.stable, cacheScope),
    ) as SdkOptions['providerOptions'],
    prepareStep: prepareStep as unknown as SdkOptions['prepareStep'],

    async onStepEnd(event) {
      logCacheUsage(cacheLabel, event?.usage);
      timer?.stepEnded(event ?? {});
      await callerOnStepEnd?.(event);
    },

    onChunk: async (event) => {
      const chunk = event.chunk;

      if (OUTPUT_CHUNKS.has(chunk.type)) {
        timer?.chunk();
      }

      if (firstTokenClock !== undefined && FIRST_TOKEN_CHUNKS.has(chunk.type)) {
        log.info(`[PERF] Model first token: ${Math.round(performance.now() - firstTokenClock)}ms (${cacheLabel})`);
        firstTokenClock = undefined;
      }

      // Log the kind of the original SDK error (never its text) before the UI stream wraps it.
      if (chunk.type === 'error') {
        apiErrors.toSafeStreamErrorMessage(chunk.error);
      }

      await callerOnChunk?.(event);
    },

    // Silent on purpose: onChunk already reported the error, and the SDK would print it unredacted.
    onError: callerOnError ?? (() => undefined),

    ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
  } as SdkOptions);
}
