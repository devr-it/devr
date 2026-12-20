import {
  createUIMessageStreamResponse,
  isStepCount,
  toUIMessageStream,
  type LanguageModelUsage,
  type ToolSet,
  type UIMessage,
} from 'ai';
import type { ActionFunctionArgs as ChatRouteArgs } from 'react-router';
import * as chatStream from '~/lib/.server/api/chat-stream';
import * as apiErrors from '~/lib/.server/api/errors';
import {
  checkAllowance,
  checkSpending,
  flushMeteredUsage,
  resolveRequestKeys,
  unpricedModelError,
} from '~/lib/.server/chat/ai-access';
import { hasImportedTemplate, narrowContext } from '~/lib/.server/chat/context-step';
import { continuationMessages } from '~/lib/.server/chat/continuation';
import { composeGuidance } from '~/lib/.server/chat/guidance';
import { progressReporter } from '~/lib/.server/chat/progress';
import { requestTimeout, retryNotice, stepLimit } from '~/lib/.server/chat/run-limits';
import { createSkillTools } from '~/lib/.server/chat/skill-tool';
import { readSoloLibrary, soloLibraryPrompt } from '~/lib/.server/chat/solo-library';
import {
  budgetPauseResponse,
  budgetReachedError,
  viewOnlyError,
  pickedModelError,
} from '~/lib/.server/chat/spend-guard';
import {
  loadLibraryGuidance,
  loadSkillCandidates,
  loadSkillInstructions,
  isViewOnly,
  usageProjectFor,
} from '~/lib/.server/chat/team-data';
import { builtInToolCallAnnotation, combineTools, disabledToolNames, webToolNames } from '~/lib/.server/chat/tool-set';
import { readChatTurn } from '~/lib/.server/chat/turn';
import { createUsageTally } from '~/lib/.server/chat/usage-tally';
import * as contextTrim from '~/lib/.server/llm/context/context-optimization';
import { getFilePaths } from '~/lib/.server/llm/context/select-context';
import { MAX_RESPONSE_SEGMENTS, type FileMap } from '~/lib/.server/llm/inference/constants';
import { applyModel, describeRoute, forceAutoModel, planRoute } from '~/lib/.server/llm/inference/router';
import { routingEnv } from '~/lib/.server/llm/inference/routing';
import { createSpendMeter } from '~/lib/.server/llm/inference/spend-meter';
import * as llmUtils from '~/lib/.server/llm/inference/utils';
import * as agentLoopModule from '~/lib/.server/llm/orchestration/agent-loop';
import * as agentStream from '~/lib/.server/llm/orchestration/agent-stream';
import * as toolInputRepair from '~/lib/.server/llm/orchestration/project-tool-input';
import { createRequestTimer, createStepTimer } from '~/lib/.server/llm/orchestration/step-timing';
import * as modelStream from '~/lib/.server/llm/orchestration/stream-text';
import * as webPrompt from '~/lib/.server/llm/prompts/prompt-web-tools';
import { sandboxConfig } from '~/lib/.server/sandbox/client';
import { applyWorkspaceConnectors } from '~/lib/.server/team/connectors';
import { selectedSkillIds } from '~/lib/.server/team/library';
import { withoutTeamAiKeys } from '~/lib/.server/team/member-keys';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { unitsForCost } from '~/lib/.server/team/usage-units';
import * as cookieSettings from '~/lib/api/cookies';
import * as projectToolCatalog from '~/lib/common/tools/projectMcp.shared';
import * as security from '~/lib/security';
import * as connectorService from '~/lib/services/mcpService';
import { buildSpendFromMessages } from '~/lib/team/ai-usage';
import { briefPrompt } from '~/lib/team/build-brief';
import { fastModeMultiplier, priceFor } from '~/lib/team/model-prices';
import { nowPrompt } from '~/lib/team/now';
import { memoryPrompt, readMemory } from '~/lib/team/project-memory';
import { skillsHubSection } from '~/lib/team/skill-catalogue';
import { VOICE_GUIDANCE } from '~/lib/voice/speakable';
import * as logging from '~/utils/logger';

/*
 * POST /api/chat: one turn of the builder chat, answered as a UI message
 * stream. In order:
 *   1. read and validate the body (turn.ts)
 *   2. decide whose AI keys pay and check the spending limits (spend-guard.ts)
 *   3. route Auto to a model, pick skills, gather team guidance
 *   4. stream the model's reply with the request's tools, metering every call
 * Refusals before step 4 are JSON errors; failures during the stream become a
 * safe error part (provider details never reach the browser).
 */

const log = logging.createScopedLogger('api.chat');

// The hosted browser connector's server id; its tools only run when the composer switch is on.
const HOSTED_BROWSER_SERVER = 'browser-use-cloud';

type ModelCallOptions = Omit<modelStream.StreamingOptions, 'messages'>;

async function answerChatTurn({ context, request }: ChatRouteArgs) {
  const requestTimer = createRequestTimer();
  const turn = await readChatTurn(request);

  if (turn instanceof Response) {
    return turn;
  }

  const { body, chatMode, files, designScheme, starterBuild, agentLoopEnabled, agentProgress } = turn;
  const env = context.cloudflare?.env;
  const cookieHeader = request.headers.get('Cookie');
  const providerSettings = cookieSettings.getProviderSettingsFromCookie(cookieHeader);

  const teamEnv = getTeamEnv(context);
  const teamUser = isTeamModeConfigured(teamEnv) ? (context.teamUser ?? undefined) : undefined;

  if (teamUser && (await isViewOnly(teamEnv, teamUser, body.projectId))) {
    return apiErrors.toApiErrorResponse(viewOnlyError());
  }

  // Signed-in members of a server with Devr Sandboxes build inside a sandbox, like the Studio does.
  const runtime =
    teamUser && sandboxConfig(teamEnv as unknown as Record<string, string | undefined>) ? 'sandbox' : 'browser';

  requestTimer.mark('body');

  /* ---------- keys and spending limits, before any model call (routing may already call one) ---------- */

  const keys = await resolveRequestKeys({ teamEnv, teamUser, env, cookieHeader });

  if (keys instanceof apiErrors.ApiError) {
    return apiErrors.toApiErrorResponse(keys);
  }

  const { memberAi, keyUse, ownKeys, apiKeys, platformOnly } = keys;

  // Where the platform picks the model, a model or service named by the client is ignored.
  const incoming = platformOnly ? forceAutoModel(turn.messages) : turn.messages;
  const priorBuild = buildSpendFromMessages(turn.messages);

  const { spend, spent, block } = await checkSpending({
    teamEnv,
    teamUser,
    buildUsd: priorBuild.usd,
    ownKeysOnly: keyUse.ownOnly,
  });

  if (block?.kind === 'build') {
    return budgetPauseResponse(turn.messages, block);
  }

  if (block) {
    return apiErrors.toApiErrorResponse(budgetReachedError(block));
  }

  // What the edition allows the organization (Community: always allowed).
  const allowance = await checkAllowance({ teamEnv, teamUser });

  if (allowance.refusal) {
    return apiErrors.toApiErrorResponse(allowance.refusal);
  }

  requestTimer.mark('budget');

  /* ---------- routing: model, service, effort and skills ---------- */

  // Solo mode: the Hub lives in the browser, which sends its skills and design system (checked and bounded there).
  const soloLibrary = teamUser ? null : readSoloLibrary(body.soloLibrary);

  // Every skill the person may use: the router may pick some up front, and the builder can load any with use_skill.
  const skillCandidates = teamUser ? await loadSkillCandidates(teamEnv, teamUser) : (soloLibrary?.candidates ?? []);

  // Skills the person attached by hand always apply; then none are picked automatically.
  const manualSkills = new Set(soloLibrary ? soloLibrary.pickedIds : selectedSkillIds(body.library));

  requestTimer.mark('skills');

  // What picking skills used; it is metered with the rest of the request below.
  const skillCalls: { provider: string; model: string; usage: LanguageModelUsage }[] = [];

  const route = await planRoute({
    messages: incoming,
    chatMode,
    autoFixAttempt: body.autoFixAttempt,
    starterBuild: starterBuild.status !== 'inactive',
    planned: Boolean(agentProgress.plan),
    stack: turn.brief.stack,
    env: keyUse.ownOnly ? withoutTeamAiKeys(routingEnv(env)) : routingEnv(env),
    apiKeys,
    skills: skillCandidates,
    pickSkills: manualSkills.size === 0,
    onUsage: ({ provider, model }, usage) => skillCalls.push({ provider, model, usage }),
    allowModel: ({ provider, model }) => !platformOnly || priceFor(provider, model) !== null,
  });

  const auto = route.auto && route.main !== null;
  requestTimer.mark('route');

  // Auto markers are rewritten so everything downstream sees a real model and service.
  const messages = route.main ? applyModel(incoming, route.main.model, route.main.provider) : incoming;

  // Side work (summary, picking files) uses the small model when it is on the same service.
  const sideModel =
    route.fast &&
    route.fast.provider === route.main?.provider &&
    (!platformOnly || priceFor(route.fast.provider, route.fast.model))
      ? route.fast.model
      : undefined;

  const newestUser = messages.findLast((message) => message.role === 'user');
  const mainCall = newestUser ? llmUtils.extractPropertiesFromMessage(newestUser) : { model: '', provider: '' };

  const pickedError = pickedModelError({
    ownKeysOnly: keyUse.ownOnly,
    provider: mainCall.provider,
    ownKeys,
    policy: memberAi.policy,
    budgets: spend.budgets,
    spent,
  });

  if (pickedError) {
    return apiErrors.toApiErrorResponse(pickedError);
  }

  /* ---------- metering ---------- */

  // Faster builds (opt-in in Settings): fast mode on a model that offers it, at its premium price.
  const fastMode =
    !platformOnly && body.fasterBuilds === true && fastModeMultiplier(mainCall.provider, mainCall.model) !== null;

  const mainTask = auto ? route.task : chatMode;

  const meter = createSpendMeter({
    provider: mainCall.provider,
    model: mainCall.model,
    fast: fastMode,
    priorUsd: priorBuild.usd,
    perBuildUsd: spend.budgets.perBuildUsd,
    userId: teamUser?.id ?? null,
    project: teamUser ? await usageProjectFor(teamEnv, teamUser, body.projectId) : (body.projectId ?? null),
    units: await unitsForCost(teamEnv),
  });

  const tally = createUsageTally();
  const stopWhenSpent = allowance.stopAtZero(meter);

  const flushUsage = () => flushMeteredUsage(teamEnv, teamUser, meter, ownKeys);

  /** Counts one finished model call and writes it at once, so a build that stops half way is still accounted for. */
  const meterCall = async (task: string, usage: Partial<LanguageModelUsage> | undefined) => {
    meter.add(task, usage);
    tally.add(usage, { withCache: true });
    await flushUsage();
  };

  if (skillCalls.length > 0) {
    skillCalls.forEach(({ usage, ...call }) => meter.add('skills', usage, call));
    await flushUsage();
  }

  const unpriced = unpricedModelError(platformOnly, mainCall.provider, mainCall.model);

  if (unpriced) {
    return apiErrors.toApiErrorResponse(unpriced);
  }

  /* ---------- guidance for the system prompt ---------- */

  const autoSkills = route.skills.filter((skill) => !manualSkills.has(skill.id));

  const library = teamUser
    ? await loadLibraryGuidance(
        teamEnv,
        teamUser,
        body.library,
        autoSkills.map((skill) => skill.id),
      )
    : soloLibrary
      ? await soloLibraryPrompt(
          soloLibrary,
          autoSkills.map((skill) => skill.id),
        )
      : undefined;

  requestTimer.mark('library');

  // While building, the builder loads any other skill itself with use_skill.
  const offerSkills = Boolean(teamUser || soloLibrary) && chatMode === 'build' && skillCandidates.length > 0;

  const teamGuidance = composeGuidance({
    library,
    skillsHub: offerSkills
      ? skillsHubSection(skillCandidates, [...manualSkills, ...autoSkills.map((skill) => skill.id)])
      : undefined,
    brief: briefPrompt(turn.brief, messages.filter((message) => message.role === 'user').length),
    memory: teamUser ? memoryPrompt(readMemory(files as never), chatMode) : undefined,
    voice: body.voice ? VOICE_GUIDANCE : undefined,
  });

  // Today's date and local time: it changes every 15 minutes, so it goes after every cached part.
  const volatileGuidance = teamUser ? nowPrompt(body.timeZone) : undefined;

  /* ---------- the reply ---------- */

  try {
    const connectors = connectorService.MCPService.getInstance();

    if (teamUser) {
      try {
        await applyWorkspaceConnectors(teamEnv);
      } catch (error) {
        log.warn('Workspace connectors unavailable for this message', error);
      }
    }

    requestTimer.mark('connectors');

    const stepTimer = createStepTimer(
      `task=${mainTask} effort=${auto ? (route.reasoning ?? '-') : '-'}${fastMode ? ' speed=fast' : ''}`,
    );

    const hostedBrowserOn = body.connectorEnabled?.browserUseCloud === true;
    const disabledTools = disabledToolNames(body.toolEnabled);
    const building = chatMode === 'build';

    const replyStream = chatStream.createChatUIMessageStream(messages, {
      execute: async ({ writer }) => {
        const progress = progressReporter(writer);

        // Where the platform picks the model, which one it picked is not shown.
        if (auto && !platformOnly) {
          progress('route', 'complete', describeRoute(route));
        }

        if (autoSkills.length > 0) {
          progress('skills', 'complete', `Using skills: ${autoSkills.map((skill) => skill.name).join(', ')}`);
        }

        // Connector tool calls the browser approved or answered are run and folded into the history.
        const history = building
          ? await connectors.processToolInvocations(messages, writer, {
              disabledTools,
              browserUseCloudEnabled: hostedBrowserOn,
            })
          : messages;

        const messageSliceId = contextTrim.getRecentChatStart(history);

        let summary: string | undefined;
        let contextFiles: FileMap | undefined;

        const narrowing = contextTrim.shouldOptimizeRequestContext({
          agentLoopEnabled,
          enabled: body.contextOptimization,
          hasFiles: getFilePaths(files ?? {}).length > 0,
          isInitialTemplateRequest: hasImportedTemplate(messages),
        });

        if (narrowing) {
          ({ summary, contextFiles } = await narrowContext({
            messages: history,
            files: files ?? {},
            env,
            apiKeys,
            providerSettings,
            promptId: body.promptId,
            contextOptimization: body.contextOptimization,
            sideModel,
            meter,
            tally,
            writer,
            progress,
          }).finally(flushUsage));
        }

        /* ---------- tools ---------- */

        const connectorTools = !building
          ? {}
          : connectors.getToolsWithoutExecute({
              disabledTools,
              disabledServers: hostedBrowserOn ? [] : [HOSTED_BROWSER_SERVER],
            });

        const projectTools: ToolSet = {};

        if (building) {
          for (const name of projectToolCatalog.getProjectToolNames(turn.webSearchEnabled)) {
            projectTools[name] = projectToolCatalog.projectToolDefinitions[name];
          }
        }

        const skillTools = !offerSkills
          ? {}
          : teamUser
            ? createSkillTools({
                skills: skillCandidates,
                load: (id) => loadSkillInstructions(teamEnv, teamUser, id),
              })
            : soloLibrary
              ? createSkillTools({ skills: skillCandidates, load: soloLibrary.load })
              : {};

        const otherToolNames = [connectorTools, projectTools, skillTools].flatMap((group) => Object.keys(group));

        const agentLoop = agentLoopModule.createAgentLoopTools(
          history,
          agentLoopEnabled,
          starterBuild.status !== 'inactive',
          otherToolNames,
        );

        const agentActive = agentProgress.status !== 'inactive';
        const agentTools = agentActive ? agentLoop.tools : {};

        const tools = combineTools({
          connector: connectorTools,
          project: projectTools,
          agent: agentTools,
          skill: skillTools,
        });

        const toolCount = Object.keys(tools).length;

        /* ---------- recovery for agent steps ---------- */

        // A pending agent step gets its own retry handling instead of the stream's built-in retries.
        const agentStepPending = agentProgress.status === 'pending';

        const notifyRetry = (reason: 'tool-call' | 'provider') =>
          progress('response', 'in-progress', retryNotice(reason));

        const recovery = agentStream.createAgentStreamRecovery(notifyRetry);

        /*
         * This mapper decides what the browser sees for a failed stream: a safe,
         * classified message, never the provider's own text. For a recovering
         * agent the first failure of the step is reported, not the retry's.
         */
        const safeError = (failure: unknown) =>
          apiErrors.toSafeStreamErrorMessage(agentStepPending ? recovery.getError(failure) : failure, platformOnly);

        // The reply that was thrown away for the retry was paid for too.
        const onToolCallRetry = (discarded?: Partial<LanguageModelUsage>) => {
          meter.add(mainTask, discarded);
          tally.add(discarded, { withCache: true });
          notifyRetry('tool-call');
        };

        let segments = 1;

        const callModel = (conversation: UIMessage[]) =>
          modelStream.streamText({
            messages: [...conversation],
            env,
            options,
            apiKeys,
            files,
            providerSettings,
            promptId: body.promptId,
            contextOptimization: body.contextOptimization,
            contextFiles,
            chatMode,
            agentMode: body.agentMode,
            designScheme,
            runtime,
            teamGuidance,
            volatileGuidance,
            summary,
            messageSliceId,
            cacheScope: 'chat',
            timer: stepTimer,
          });

        const hostedBrowserTools = Object.keys(connectorTools).filter(
          (name) => connectors.getToolServerName(name) === HOSTED_BROWSER_SERVER,
        );

        const abortSignal = request.signal;

        const options: ModelCallOptions = {
          system: webPrompt.getWebResearchInstructions({
            webToolNames: webToolNames(projectTools),
            browserUseToolNames: hostedBrowserTools,
          }),
          ...(toolCount === 0 ? {} : { tools, ...(agentActive ? { prepareStep: agentLoop.prepareStep } : {}) }),
          ...(building ? { repairToolCall: toolInputRepair.repairBuildToolCall } : {}),
          stopWhen: [
            isStepCount(stepLimit(agentLoopEnabled, body.maxLLMSteps)),

            // Past the per-build limit: end after this step; the next request pauses and asks.
            meter.stopAtBuildLimit,

            // Nothing left to spend (the edition's allowance): end after this step; the next request is refused.
            ...(stopWhenSpent ? [stopWhenSpent] : []),
          ],
          timeout: requestTimeout(agentStepPending),
          ...(agentStepPending ? { onError: recovery.onError, streamRetries: 0, onToolCallRetry } : {}),
          abortSignal,
          telemetry: { functionId: ['devr', 'chat'].join('-') },

          // Thinking: effort follows the task (the SDK maps it per model).
          ...(auto && route.reasoning ? { reasoning: route.reasoning } : {}),
          ...(fastMode ? { providerOptions: { anthropic: { speed: 'fast' } } } : {}),

          onStepEnd: async (step) => {
            if (step.finishReason === 'error') {
              // Leave the recovery state alone: the step failed and may be retried.
            } else {
              recovery.stepSucceeded();
            }

            for (const call of step.toolCalls) {
              connectors.processToolCall(call, writer);

              const annotation = builtInToolCallAnnotation(call, {
                project: projectTools,
                agent: agentTools,
                skill: skillTools,
              });

              if (annotation) {
                writer.write({ type: 'data-toolCall', data: annotation });
              }
            }

            await meterCall(mainTask, step.usage);
          },

          // Stopped or failed: whatever was counted and not written yet is written now.
          onAbort: flushUsage,
          onStepError: flushUsage,

          onEnd: async ({ text, finishReason }) => {
            requestTimer.finished(stepTimer.id, stepTimer.steps);

            if (finishReason !== 'error' && finishReason !== 'length') {
              writer.write({ type: 'data-usage', data: { ...tally.totals(), ...meter.usageFields() } });
              progress('response', 'complete', 'Response Generated');
            }

            await flushUsage();

            const cutOff = finishReason === 'length';

            if (!cutOff) {
              return;
            }

            // Cut off at the output limit: continue in a new call, a bounded number of times.
            if (segments >= MAX_RESPONSE_SEGMENTS) {
              throw new Error('Cannot continue message: Maximum segments reached');
            }

            segments += 1;
            log.info(`Reply reached the output limit; continuing (${MAX_RESPONSE_SEGMENTS - segments} left)`);
            history.push(...continuationMessages(history, text));

            const continued = await callModel(history);

            writer.merge(
              toUIMessageStream({ stream: continued.stream, sendStart: false, sendFinish: false, onError: safeError }),
            );
          },
        };

        progress('response', 'in-progress', 'Generating Response');
        requestTimer.mark('tools');
        requestTimer.setupDone(stepTimer.id, mainTask);

        const result = await callModel(history);

        /*
         * The model's errors become chunks in *this* toUIMessageStream, whose
         * default text is a generic "An error occurred."; the safe mapper must
         * be passed here, not only to the outer stream.
         */
        writer.merge(
          toUIMessageStream({ stream: result.stream, sendStart: false, sendFinish: true, onError: safeError }),
        );
      },
      onError: (failure) => apiErrors.toSafeStreamErrorMessage(failure, platformOnly),
    });

    // Sets the UI message stream headers and keeps idle connections open while tools run.
    return createUIMessageStreamResponse({ stream: replyStream, keepAliveMs: 15_000 });
  } catch (failure) {
    log.error('Chat turn failed before streaming');

    // A missing key keeps its typed status and retryability, which the chat reads to pick its alert.
    const reason = failure instanceof Error ? failure.message : String(failure);
    const missingKey = reason.includes('API key');

    return apiErrors.toApiErrorResponse(
      missingKey ? apiErrors.toMissingCredentialError('unknown', reason, platformOnly) : failure,
    );
  }
}

export const action = security.withSecurity(answerChatTurn, { allowedMethods: ['POST'] });
