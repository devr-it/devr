import { budgetReachedError, keyPolicyError, pickedModelError, spendingBlock } from './spend-guard';
import {
  loadMemberAiSetup,
  loadSpendState,
  NO_SPEND,
  saveUsage,
  usageProjectFor,
  type MemberAiSetup,
  type SpendState,
} from './team-data';
import { ApiError } from '~/lib/.server/api/errors';
import { platformAiMissingError } from '~/lib/.server/cloud-readiness';
import { getEdition } from '~/lib/.server/edition';
import { resolveTaskModel, routingEnv, type RouteTask } from '~/lib/.server/llm/routing';
import { createSpendMeter, type SpendMeter } from '~/lib/.server/llm/spend-meter';
import type { TeamUser } from '~/lib/.server/team/auth';
import { hasTeamAiKeys, keysForRequest, withoutTeamAiKeys } from '~/lib/.server/team/member-keys';
import type { TeamEnv } from '~/lib/.server/team/sql';
import { currentOrgId, inOrg } from '~/lib/.server/team/tenant';
import { getApiKeysFromCookie } from '~/lib/api/cookies';
import type { BudgetBlock, SpendSoFar } from '~/lib/team/ai-usage';
import { callCost } from '~/lib/team/model-prices';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('ai-access');

/*
 * Whose AI keys pay for a request and whether its spending limits allow it,
 * shared by every route that calls a model for a person (the chat, the prompt
 * improver, briefs, check plans, suggestions, Hub drafts). Solo mode (no team user) uses the cookie keys and has no limits.
 */

export interface RequestKeys {
  memberAi: MemberAiSetup;
  keyUse: ReturnType<typeof keysForRequest>;

  /** The person's own keys this request may use; empty when the policy says team keys only. */
  ownKeys: Record<string, string>;

  /** Cookie keys, overridden by the person's own keys. */
  apiKeys: Record<string, string>;
}

/** The keys a request runs on, the 402 the key policy answers with, or (Devr Cloud) the 503 for a server not set up yet. */
export async function resolveRequestKeys(options: {
  teamEnv: TeamEnv;
  teamUser: TeamUser | undefined;
  env: unknown;
  cookieHeader: string | null;
}): Promise<RequestKeys | ApiError> {
  const { teamEnv, teamUser } = options;

  // Devr Cloud: every call runs on the platform's keys and is charged in credits; personal and browser keys are ignored.
  const platformOnly = (await getEdition(teamEnv)).platformKeysOnly;

  // ...so a Cloud server without its AI keys or Stripe keys says so (503) instead of a confusing key or credits error.
  if (platformOnly) {
    const missing = platformAiMissingError((options.env ?? teamEnv) as Record<string, unknown>);

    if (missing) {
      return missing;
    }
  }

  const memberAi: MemberAiSetup = platformOnly
    ? { ownKeys: {}, policy: 'shared' }
    : teamUser
      ? await loadMemberAiSetup(teamEnv, teamUser)
      : { ownKeys: {}, policy: 'shared-byok' };

  const keyUse = keysForRequest(memberAi.ownKeys, memberAi.policy, !teamUser || hasTeamAiKeys(routingEnv(options.env)));

  const keyError = keyPolicyError(keyUse.blocked);

  if (keyError) {
    return keyError;
  }

  // With own keys every call is billed to the person; 'shared' ignores personal keys entirely.
  const ownKeys = keyUse.useOwnKeys ? memberAi.ownKeys : {};
  const apiKeys = platformOnly ? {} : { ...getApiKeysFromCookie(options.cookieHeader), ...ownKeys };

  return { memberAi, keyUse, ownKeys, apiKeys };
}

export interface SpendCheck {
  spend: SpendState;
  spent: SpendSoFar;

  /** The limit this request runs into, if any. */
  block: BudgetBlock | null;
}

/**
 * The person's and workspace's spending so far and the limit it hits.
 * `buildUsd` is what the current build has cost; null for a call that is not
 * part of a build, which the per-build limit then does not apply to.
 */
export async function checkSpending(options: {
  teamEnv: TeamEnv;
  teamUser: TeamUser | undefined;
  buildUsd: number | null;
  ownKeysOnly: boolean;
}): Promise<SpendCheck> {
  const { teamEnv, teamUser, buildUsd } = options;
  const spend = teamUser ? await loadSpendState(teamEnv, teamUser) : NO_SPEND;

  const spent = {
    buildUsd: buildUsd ?? 0,
    personTodayUsd: spend.personTodayUsd,
    personMonthUsd: spend.personMonthUsd,
    workspaceMonthUsd: spend.workspaceMonthUsd,
  };

  const budgets = buildUsd === null ? { ...spend.budgets, perBuildUsd: null } : spend.budgets;

  return { spend, spent, block: spendingBlock(budgets, spent, options.ownKeysOnly) };
}

type MeterSteps = Parameters<SpendMeter['requestUsdWith']>[0];

export const EMAIL_UNVERIFIED_MESSAGE =
  'Confirm your email to start building: open the link we sent you, or use “Send a new link” at the bottom of the page.';

export interface CreditGate {
  /** The 402 to answer with instead of calling a model, or null. */
  refusal: ApiError | null;

  /**
   * Stop condition for a build: ends it after the step that spends the
   * organization's last credits (the next request is then refused). Null
   * when nothing is metered (Community).
   */
  stopAtZero(meter: Pick<SpendMeter, 'requestUsdWith'>): ((input: { steps: MeterSteps }) => boolean) | null;
}

/**
 * Devr Cloud: the organization needs an active plan and credits before any
 * model call. Community: always allowed, nothing to stop. The per-person and
 * per-build limits (checkSpending) apply in both.
 */
export async function checkCredits(options: { teamEnv: TeamEnv; teamUser: TeamUser | undefined }): Promise<CreditGate> {
  // Signed up with an email address that is not confirmed yet (Devr Cloud): nothing is built until it is.
  if (options.teamUser?.emailUnverified) {
    return {
      refusal: new ApiError(EMAIL_UNVERIFIED_MESSAGE, { status: 403, code: 'email_unverified', isRetryable: false }),
      stopAtZero: () => null,
    };
  }

  const edition = await getEdition(options.teamEnv);
  const check = await edition.checkCredits(options.teamEnv, options.teamUser);

  if (!check.allowed) {
    return {
      refusal: new ApiError(check.message, { status: 402, code: check.code, isRetryable: false }),
      stopAtZero: () => null,
    };
  }

  const { remainingMicro } = check;

  return {
    refusal: null,
    stopAtZero: (meter) =>
      remainingMicro === null
        ? null
        : ({ steps }) => edition.creditsFor(options.teamEnv, meter.requestUsdWith(steps)) >= remainingMicro,
  };
}

/**
 * Writes the meter's pending rows for a team member, marking calls billed to
 * their own keys, then charges them to the organization's credits (Devr Cloud;
 * a no-op in Community).
 */
export async function flushMeteredUsage(
  teamEnv: TeamEnv,
  teamUser: TeamUser | undefined,
  meter: SpendMeter,
  ownKeys: Record<string, string>,
): Promise<void> {
  const rows = meter.take().map((row) => ({ ...row, ownKey: Boolean(ownKeys[row.provider]) }));

  if (!teamUser || rows.length === 0) {
    return;
  }

  /*
   * Usage is often flushed from a stream callback, which may run outside the request's scope:
   * it is saved and charged in the person's own organization, explicitly (docs/organizations.md).
   */
  await inOrg(teamUser.orgId ?? currentOrgId(), () => saveAndCharge(teamEnv, rows));
}

async function saveAndCharge(
  teamEnv: TeamEnv,
  rows: Array<ReturnType<SpendMeter['take']>[number] & { ownKey: boolean }>,
): Promise<void> {
  await saveUsage(teamEnv, rows);

  const edition = await getEdition(teamEnv);

  if (edition.name === 'community') {
    return;
  }

  await edition.chargeUsage(
    teamEnv,
    rows.map((row) => ({
      userId: row.userId,
      task: row.task,
      ownKey: row.ownKey,
      costUsd: callCost(row.provider, row.model, row.tokens, { fast: row.fast }) ?? 0,
    })),
  );
}

export interface SideCall {
  /** The service and model the call runs on, after routing. */
  provider: string;
  model: string;

  /** The keys the call may use (empty in Devr Cloud: the platform's keys only). */
  apiKeys: Record<string, string>;

  /**
   * After the call: records its usage under the task name and charges it
   * (Devr Cloud). Never throws, so a finished answer is never lost to it.
   */
  record(usage: Parameters<SpendMeter['add']>[1]): Promise<void>;
}

/**
 * Everything a one-shot model call outside the chat needs before it runs
 * (briefs, check plans, suggestions, Hub drafts, the prompt improver), with
 * the same rules as the chat: the key policy, the person's and workspace's
 * daily and monthly limits (no per-build limit: it is not part of a build),
 * and in Devr Cloud the organization's plan and credits. Returns the 402 to
 * answer with instead of calling a model, or the call's model and keys.
 */
export async function prepareSideCall(options: {
  teamEnv: TeamEnv;
  teamUser: TeamUser | undefined;
  env: unknown;
  cookieHeader: string | null;

  /** The routing task that picks the model. */
  routeTask: RouteTask;

  /** The name the call's usage is recorded and charged under (see taskLabel). */
  usageTask: string;
  picked: { model: string; provider: string };
  projectId?: string;
}): Promise<SideCall | ApiError> {
  const { teamEnv, teamUser, env } = options;

  const keys = await resolveRequestKeys({ teamEnv, teamUser, env, cookieHeader: options.cookieHeader });

  if (keys instanceof ApiError) {
    return keys;
  }

  const { memberAi, keyUse, ownKeys, apiKeys } = keys;

  const { spend, spent, block } = await checkSpending({
    teamEnv,
    teamUser,
    buildUsd: null,
    ownKeysOnly: keyUse.ownOnly,
  });

  if (block) {
    return budgetReachedError(block);
  }

  const credits = await checkCredits({ teamEnv, teamUser });

  if (credits.refusal) {
    return credits.refusal;
  }

  const { model, provider } = await resolveTaskModel(
    options.routeTask,
    options.picked,
    keyUse.ownOnly ? withoutTeamAiKeys(routingEnv(env)) : routingEnv(env),
    apiKeys,
  );

  const pickedError = pickedModelError({
    ownKeysOnly: keyUse.ownOnly,
    provider,
    ownKeys,
    policy: memberAi.policy,
    budgets: spend.budgets,
    spent,
  });

  if (pickedError) {
    return pickedError;
  }

  const meter = createSpendMeter({
    provider,
    model,
    priorUsd: 0,
    perBuildUsd: null,
    userId: teamUser?.id ?? null,
    project: teamUser ? await usageProjectFor(teamEnv, teamUser, options.projectId) : (options.projectId ?? null),
  });

  return {
    provider,
    model,
    apiKeys,
    async record(usage) {
      try {
        if (usage) {
          meter.add(options.usageTask, usage);
        }

        await flushMeteredUsage(teamEnv, teamUser, meter, ownKeys);
      } catch (error) {
        logger.error(`Recording ${options.usageTask} usage failed`, error instanceof Error ? error.message : error);
      }
    },
  };
}

/**
 * A side call's refusal (key policy, spending limit, credits) in the route's
 * own answer shape: its usual empty answer plus the reason and code, with the
 * refusal's status (402), so the page can show why nothing came back.
 */
export function sideCallRefusal(refusal: ApiError, emptyAnswer: Record<string, unknown> = {}): Response {
  return Response.json(
    { ...emptyAnswer, error: refusal.message, code: refusal.code },
    { status: refusal.status, headers: { 'Cache-Control': 'no-store' } },
  );
}
