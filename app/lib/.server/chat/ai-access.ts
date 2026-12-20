import { budgetReachedError, viewOnlyError, keyPolicyError, pickedModelError, spendingBlock } from './spend-guard';
import {
  loadMemberAiSetup,
  loadSpendState,
  NO_SPEND,
  saveUsage,
  isViewOnly,
  usageProjectFor,
  type MemberAiSetup,
  type SpendState,
} from './team-data';
import { ApiError } from '~/lib/.server/api/errors';
import { getEdition } from '~/lib/.server/edition';
import { resolveTaskModel, routingEnv, type RouteTask } from '~/lib/.server/llm/inference/routing';
import { createSpendMeter, type PendingUsage, type SpendMeter } from '~/lib/.server/llm/inference/spend-meter';
import type { TeamUser } from '~/lib/.server/team/auth';
import { hasTeamAiKeys, keysForRequest, withoutTeamAiKeys } from '~/lib/.server/team/member-keys';
import type { TeamEnv } from '~/lib/.server/team/sql';
import { currentOrgId, inOrg } from '~/lib/.server/team/tenant';
import { getApiKeysFromCookie } from '~/lib/api/cookies';
import type { BudgetBlock, SpendSoFar } from '~/lib/team/ai-usage';
import { callCost, priceFor } from '~/lib/team/model-prices';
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

  /** Every call runs on the platform's keys, and the platform picks the model (Auto) whatever the client sent. */
  platformOnly: boolean;
}

/** The keys a request runs on, the 402 the key policy answers with, or the edition's 503 for a server not set up yet. */
export async function resolveRequestKeys(options: {
  teamEnv: TeamEnv;
  teamUser: TeamUser | undefined;
  env: unknown;
  cookieHeader: string | null;
}): Promise<RequestKeys | ApiError> {
  const { teamEnv, teamUser } = options;

  // Some editions run every call on the platform's keys; personal and browser keys are then ignored.
  const edition = await getEdition(teamEnv);
  const platformOnly = edition.platformKeysOnly;

  // ...so a server not set up for that says so (503) instead of a confusing key error.
  if (platformOnly) {
    const missing = edition.unavailable((options.env ?? teamEnv) as Record<string, unknown>);

    if (missing) {
      return new ApiError(missing.message, { status: 503, code: missing.code, isRetryable: false });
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

  return { memberAi, keyUse, ownKeys, apiKeys, platformOnly };
}

/**
 * Where the platform pays for every call (Devr Cloud), a model with no known
 * price is refused: its use could not be charged. Null when the call may run.
 */
export function unpricedModelError(platformOnly: boolean, provider: string, model: string): ApiError | null {
  if (!platformOnly || priceFor(provider, model)) {
    return null;
  }

  logger.error(`Refused ${provider}/${model}: no known price, so its use could not be charged`);

  return new ApiError('This AI model isn’t available right now. Try again in a few minutes.', {
    status: 503,
    code: 'model_unavailable',
    isRetryable: true,
  });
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

  const edition = await getEdition(teamEnv);
  const amount = (usd: number) => edition.amountText(teamEnv as Record<string, unknown>, usd);

  return { spend, spent, block: spendingBlock(budgets, spent, options.ownKeysOnly, amount) };
}

type MeterSteps = Parameters<SpendMeter['requestUsdWith']>[0];

export const EMAIL_UNVERIFIED_MESSAGE =
  'Confirm your email to start building: open the link we sent you, or use “Send a new link” at the bottom of the page.';

export interface AllowanceGate {
  /** The 402 to answer with instead of calling a model, or null. */
  refusal: ApiError | null;

  /**
   * Stop condition for a build: ends it after the step that spends what the
   * organization has left (the next request is then refused). Null when
   * nothing is metered (Community).
   */
  stopAtZero(meter: Pick<SpendMeter, 'requestUsdWith'>): ((input: { steps: MeterSteps }) => boolean) | null;
}

/**
 * Whether the edition lets the organization spend before any model call.
 * Community: always allowed, nothing to stop. The per-person and per-build
 * limits (checkSpending) apply in every edition.
 */
export async function checkAllowance(options: {
  teamEnv: TeamEnv;
  teamUser: TeamUser | undefined;
}): Promise<AllowanceGate> {
  // Signed up with an email address that is not confirmed yet: nothing is built until it is.
  if (options.teamUser?.emailUnverified) {
    return {
      refusal: new ApiError(EMAIL_UNVERIFIED_MESSAGE, { status: 403, code: 'email_unverified', isRetryable: false }),
      stopAtZero: () => null,
    };
  }

  const edition = await getEdition(options.teamEnv);
  const check = await edition.checkAllowance(options.teamEnv, options.teamUser);

  if (!check.allowed) {
    return {
      refusal: new ApiError(check.message, {
        status: 402,
        code: check.code,
        isRetryable: false,
        notice: check.notice,
      }),
      stopAtZero: () => null,
    };
  }

  const { remaining } = check;

  return {
    refusal: null,
    stopAtZero: (meter) =>
      remaining === null
        ? null
        : ({ steps }) => edition.unitsFor(options.teamEnv, meter.requestUsdWith(steps)) >= remaining,
  };
}

/**
 * Writes the meter's pending rows for a team member, marking calls paid with
 * their own keys, then hands them to the edition (a no-op in Community).
 * Never throws. Rows that could not be written or charged go back to the
 * meter, so the next flush (after the next step) tries them again.
 */
export async function flushMeteredUsage(
  teamEnv: TeamEnv,
  teamUser: TeamUser | undefined,
  meter: SpendMeter,
  ownKeys: Record<string, string>,
): Promise<void> {
  const rows: PendingUsage[] = meter.take().map((row) => ({ ...row, ownKey: Boolean(ownKeys[row.provider]) }));

  if (!teamUser || rows.length === 0) {
    return;
  }

  /*
   * Usage is often flushed from a stream callback, which may run outside the request's scope:
   * it is saved and charged in the person's own organization, explicitly (docs/organizations.md).
   */
  try {
    await inOrg(teamUser.orgId ?? currentOrgId(), () => saveAndCharge(teamEnv, rows));
  } catch (error) {
    logger.error('Could not record AI use yet', error instanceof Error ? error.message : error);
  }

  const unfinished = rows.filter((row) => !row.saved || !row.charged);

  if (unfinished.length > 0) {
    meter.restore(unfinished);
  }
}

/** Writes and charges rows, marking each as it is done. A usage row that fails to save is charged all the same. */
async function saveAndCharge(teamEnv: TeamEnv, rows: PendingUsage[]): Promise<void> {
  const unsaved = rows.filter((row) => !row.saved);

  const saved = await saveUsage(
    teamEnv,
    unsaved.map(({ id: _id, saved: _saved, charged: _charged, ...record }) => record),
  );

  unsaved.forEach((row) => (row.saved = saved));

  const uncharged = rows.filter((row) => !row.charged);
  const edition = await getEdition(teamEnv);

  if (edition.name === 'community' || uncharged.length === 0) {
    uncharged.forEach((row) => (row.charged = true));
    return;
  }

  // Each call carries its id: the edition charges it once, however often it is handed over.
  await edition.chargeUsage(
    teamEnv,
    uncharged.map((row) => ({
      id: row.id,
      userId: row.userId,
      task: row.task,
      ownKey: row.ownKey,
      costUsd: callCost(row.provider, row.model, row.tokens, { fast: row.fast }) ?? 0,
    })),
  );

  uncharged.forEach((row) => (row.charged = true));
}

/** The usage a failed call's error reports, when the SDK knows it (e.g. an answer it could not use). */
export function usageOfFailure(error: unknown): Parameters<SpendMeter['add']>[1] {
  const usage = (error as { usage?: unknown } | null | undefined)?.usage;

  return usage && typeof usage === 'object' ? (usage as Parameters<SpendMeter['add']>[1]) : undefined;
}

export interface SideCall {
  /** The service and model the call runs on, after routing. */
  provider: string;
  model: string;

  /** The keys the call may use (empty when the edition runs on the platform's keys only). */
  apiKeys: Record<string, string>;

  /**
   * After the call (or when it fails but its usage is known): records its usage under the task name and hands it to
   * the edition. Never throws, so a finished answer is never lost to it.
   */
  record(usage: Parameters<SpendMeter['add']>[1]): Promise<void>;
}

/**
 * Everything a one-shot model call outside the chat needs before it runs
 * (briefs, check plans, suggestions, Hub drafts, the prompt improver), with
 * the same rules as the chat: the key policy, the person's and workspace's
 * daily and monthly limits (no per-build limit: it is not part of a build),
 * and what the edition allows. Returns the 402 to
 * answer with instead of calling a model, or the call's model and keys.
 */
export async function prepareSideCall(options: {
  teamEnv: TeamEnv;
  teamUser: TeamUser | undefined;
  env: unknown;
  cookieHeader: string | null;

  /** The routing task that picks the model. */
  routeTask: RouteTask;

  /** The name the call's usage is recorded under (see taskLabel). */
  usageTask: string;
  picked: { model: string; provider: string };
  projectId?: string;
}): Promise<SideCall | ApiError> {
  const { teamEnv, teamUser, env } = options;

  if (teamUser && (await isViewOnly(teamEnv, teamUser, options.projectId))) {
    return viewOnlyError();
  }

  const keys = await resolveRequestKeys({ teamEnv, teamUser, env, cookieHeader: options.cookieHeader });

  if (keys instanceof ApiError) {
    return keys;
  }

  const { memberAi, keyUse, ownKeys, apiKeys, platformOnly } = keys;

  const { spend, spent, block } = await checkSpending({
    teamEnv,
    teamUser,
    buildUsd: null,
    ownKeysOnly: keyUse.ownOnly,
  });

  if (block) {
    return budgetReachedError(block);
  }

  const allowance = await checkAllowance({ teamEnv, teamUser });

  if (allowance.refusal) {
    return allowance.refusal;
  }

  const { model, provider } = await resolveTaskModel(
    options.routeTask,
    options.picked,
    keyUse.ownOnly ? withoutTeamAiKeys(routingEnv(env)) : routingEnv(env),
    apiKeys,
  );

  const unpriced = unpricedModelError(platformOnly, provider, model);

  if (unpriced) {
    return unpriced;
  }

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
 * A side call's refusal (key policy, spending limit, the edition's allowance) in the route's
 * own answer shape: its usual empty answer plus the reason and code, with the
 * refusal's status (402), so the page can show why nothing came back.
 */
export function sideCallRefusal(refusal: ApiError, emptyAnswer: Record<string, unknown> = {}): Response {
  return Response.json(
    { ...emptyAnswer, error: refusal.message, code: refusal.code },
    { status: refusal.status, headers: { 'Cache-Control': 'no-store' } },
  );
}
