import { budgetState, recordUsage, type UsageRecord } from '~/lib/.server/team/ai-usage';
import type { TeamUser } from '~/lib/.server/team/auth';
import { buildLibraryPrompt, getSkillInstructions, listSkillCandidates } from '~/lib/.server/team/library';
import { aiKeysPolicy, memberApiKeys } from '~/lib/.server/team/member-keys';
import { withSql, type TeamEnv } from '~/lib/.server/team/sql';
import { getProjectAccess } from '~/lib/.server/team/store';
import { DEFAULT_BUDGETS, type AiBudgets } from '~/lib/team/ai-usage';
import type { AiKeysPolicy } from '~/lib/team/member-keys';
import type { SkillCandidate } from '~/lib/team/skill-catalogue';
import { createScopedLogger } from '~/utils/logger';

/*
 * What a chat request reads from and writes to the team database. Every read
 * falls back to a safe default when the database is unavailable, so a chat
 * still works (on the defaults) and the failure is logged without content.
 */

const logger = createScopedLogger('api.chat');

async function orFallback<T>(what: string, env: TeamEnv, run: Parameters<typeof withSql<T>>[1], fallback: T) {
  try {
    return await withSql(env, run);
  } catch (error) {
    logger.warn(`Could not ${what}`, error instanceof Error ? error.message : error);
    return fallback;
  }
}

/**
 * The project a request's usage is charged to: only one the person can open.
 * A project the server does not know yet (its first message) or one they
 * cannot see is not used as a label, so nobody can charge usage to another
 * person's project.
 */
export async function usageProjectFor(env: TeamEnv, user: TeamUser, projectId: string | undefined) {
  if (!projectId) {
    return null;
  }

  const access = await orFallback('check project access', env, (sql) => getProjectAccess(sql, user, projectId), 'none');

  return access === 'none' ? null : projectId;
}

/**
 * True when the person may only view this project. The Studio hides the composer from them; this
 * refuses a hand-made request too, so a viewer never spends the organization's AI on it.
 * A project the server does not know yet is the person's own new one.
 */
export async function isViewOnly(env: TeamEnv, user: TeamUser, projectId: string | undefined): Promise<boolean> {
  if (!projectId) {
    return false;
  }

  return (
    (await orFallback('check project access', env, (sql) => getProjectAccess(sql, user, projectId), 'none')) === 'view'
  );
}

export interface MemberAiSetup {
  ownKeys: Record<string, string>;
  policy: AiKeysPolicy;
}

/** The person's own AI keys and the organization's key policy. */
export function loadMemberAiSetup(env: TeamEnv, user: TeamUser): Promise<MemberAiSetup> {
  return orFallback(
    'load personal AI keys',
    env,
    async (sql) => {
      const [ownKeys, policy] = await Promise.all([memberApiKeys(sql, env, user.id), aiKeysPolicy(sql)]);
      return { ownKeys, policy };
    },
    { ownKeys: {}, policy: 'shared-byok' },
  );
}

export interface SpendState {
  budgets: AiBudgets;
  personTodayUsd: number;
  personMonthUsd: number;
  workspaceMonthUsd: number;
}

export const NO_SPEND: SpendState = {
  budgets: DEFAULT_BUDGETS,
  personTodayUsd: 0,
  personMonthUsd: 0,
  workspaceMonthUsd: 0,
};

/** The person's limits and what they and the workspace have spent so far. */
export function loadSpendState(env: TeamEnv, user: TeamUser): Promise<SpendState> {
  return orFallback('check AI spending limits', env, (sql) => budgetState(sql, user.id), NO_SPEND);
}

/** Every team skill this person may use: picked up front by the router, or loaded by the builder with use_skill. */
export function loadSkillCandidates(env: TeamEnv, user: TeamUser): Promise<SkillCandidate[]> {
  return orFallback(
    'load team skills for this request',
    env,
    (sql) => listSkillCandidates(sql, user),
    [] as SkillCandidate[],
  );
}

/** One skill's full instructions for use_skill; throws when the database fails, so the tool can say so. */
export function loadSkillInstructions(env: TeamEnv, user: TeamUser, id: string) {
  return withSql(env, (sql) => getSkillInstructions(sql, user, id));
}

/** The selected design system, the attached skills and the automatic ones, as prompt text. */
export async function loadLibraryGuidance(
  env: TeamEnv,
  user: TeamUser,
  selection: unknown,
  autoSkillIds: string[],
): Promise<string | undefined> {
  const text = await orFallback(
    'load team library for this request',
    env,
    (sql) => buildLibraryPrompt(sql, user, selection ?? {}, autoSkillIds),
    '',
  );

  return text || undefined;
}

/** Writes usage rows; a failure is logged, never fails the chat, and answers false. */
export async function saveUsage(env: TeamEnv, rows: UsageRecord[]): Promise<boolean> {
  return (
    rows.length === 0 || (await orFallback('save AI usage', env, (sql) => recordUsage(sql, rows), false)) !== false
  );
}
