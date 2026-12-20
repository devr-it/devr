import type { TeamUser } from './auth';
import { audit, type RequestMeta } from './security';
import type { Sql } from './sql';
import {
  DEFAULT_BUDGETS,
  limitsForPerson,
  parseBudgets,
  parsePersonLimits,
  recommendedMonthlyUsd,
  summarizeUsage,
  type AiBudgets,
  type PersonLimits,
  type UsageGroupRow,
  type UsageSummary,
} from '~/lib/team/ai-usage';
import { callCost, type TokenCounts } from '~/lib/team/model-prices';

/*
 * AI spend in team mode: one ai_usage row per model call (who, which project,
 * which model, token counts and dollars; never prompt content), the
 * workspace's spending limits, and the monthly roll-up for Settings → Usage.
 *
 * Days and months are counted in UTC.
 */

export const WORKSPACE = 'default';

export interface UsageRecord {
  userId: string | null;
  project: string | null;
  provider: string;
  model: string;
  task: string;
  tokens: TokenCounts;

  /** Fast mode: priced at the model's fast-mode rate. */
  fast?: boolean;

  /** Billed to the person's own key: left out of the team's budgets. */
  ownKey?: boolean;
}

function int(value: number) {
  return Math.max(0, Math.min(2_000_000_000, Math.round(Number.isFinite(value) ? value : 0)));
}

/**
 * Writes usage rows. Never throws: a failed write must not break the reply it describes.
 * False when the rows were not written, so the caller can try again.
 */
export async function recordUsage(sql: Sql, records: readonly UsageRecord[]): Promise<boolean> {
  if (records.length === 0) {
    return true;
  }

  try {
    const rows = records.map((record) => ({
      workspace: WORKSPACE,
      user_id: record.userId,
      project: record.project ? record.project.slice(0, 200) : null,
      model: record.model.slice(0, 200),
      provider: record.provider.slice(0, 64),
      task: record.task.slice(0, 32),
      input: int(record.tokens.input),
      output: int(record.tokens.output),
      cache_read: int(record.tokens.cacheRead),
      cache_write: int(record.tokens.cacheWrite),
      usd: callCost(record.provider, record.model, record.tokens, { fast: record.fast }),
      own_key: record.ownKey === true,
    }));

    await sql`insert into ai_usage ${sql(rows as never)}`;

    return true;
  } catch (error) {
    console.error('AI usage write failed', error instanceof Error ? error.message : error);
    return false;
  }
}

function limit(value: unknown): number | null {
  const number = value === null || value === undefined ? NaN : Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

export async function loadBudgets(sql: Sql): Promise<AiBudgets> {
  const [row] = await sql<
    {
      per_build_usd: unknown;
      per_person_daily_usd: unknown;
      per_person_monthly_usd: unknown;
      workspace_monthly_usd: unknown;
    }[]
  >`
    select per_build_usd, per_person_daily_usd, per_person_monthly_usd, workspace_monthly_usd
    from ai_budgets where id = 1`;

  if (!row) {
    return { ...DEFAULT_BUDGETS };
  }

  return {
    perBuildUsd: limit(row.per_build_usd),
    perPersonDailyUsd: limit(row.per_person_daily_usd),
    perPersonMonthlyUsd: limit(row.per_person_monthly_usd),
    workspaceMonthlyUsd: limit(row.workspace_monthly_usd),
  };
}

export async function saveBudgets(
  sql: Sql,
  user: TeamUser,
  input: unknown,
  meta: RequestMeta,
): Promise<{ ok: true; budgets: AiBudgets } | { ok: false; error: string }> {
  const parsed = parseBudgets(input);

  if (!parsed.ok) {
    return parsed;
  }

  const { perBuildUsd, perPersonDailyUsd, perPersonMonthlyUsd, workspaceMonthlyUsd } = parsed.budgets;

  await sql`
    insert into ai_budgets
      (id, per_build_usd, per_person_daily_usd, per_person_monthly_usd, workspace_monthly_usd, updated_by, updated_at)
    values (1, ${perBuildUsd}, ${perPersonDailyUsd}, ${perPersonMonthlyUsd}, ${workspaceMonthlyUsd}, ${user.id}, now())
    on conflict (org_id, id) do update set
      per_build_usd = excluded.per_build_usd,
      per_person_daily_usd = excluded.per_person_daily_usd,
      per_person_monthly_usd = excluded.per_person_monthly_usd,
      workspace_monthly_usd = excluded.workspace_monthly_usd,
      updated_by = excluded.updated_by,
      updated_at = now()`;

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'workspace.budgets',
    ip: meta.ip,
    detail: { ...parsed.budgets },
  });

  return parsed;
}

function personLimitsFrom(row: { daily_usd: unknown; monthly_usd: unknown } | undefined): PersonLimits | null {
  return row ? { dailyUsd: limit(row.daily_usd), monthlyUsd: limit(row.monthly_usd) } : null;
}

/** One person's own limits (null when they use the organization's defaults). */
export async function loadPersonLimits(sql: Sql, userId: string): Promise<PersonLimits | null> {
  const [row] = await sql<{ daily_usd: unknown; monthly_usd: unknown }[]>`
    select daily_usd, monthly_usd from member_ai_limits where user_id = ${userId}`;

  return personLimitsFrom(row);
}

/** Every person's own limits, by user id. */
export async function loadAllPersonLimits(sql: Sql): Promise<Map<string, PersonLimits>> {
  const rows = await sql<{ user_id: string; daily_usd: unknown; monthly_usd: unknown }[]>`
    select user_id::text as user_id, daily_usd, monthly_usd from member_ai_limits`;

  return new Map(rows.map((row) => [row.user_id, personLimitsFrom(row)!]));
}

/** Sets (or clears, with both empty) one person's limits. Admins and the owner only. */
export async function savePersonLimits(
  sql: Sql,
  admin: TeamUser,
  userId: unknown,
  input: unknown,
  meta: RequestMeta,
): Promise<{ ok: true; limits: PersonLimits } | { ok: false; error: string }> {
  if (typeof userId !== 'string' || !/^[0-9a-f-]{36}$/i.test(userId)) {
    return { ok: false, error: 'Unknown person.' };
  }

  const parsed = parsePersonLimits(input);

  if (!parsed.ok) {
    return parsed;
  }

  const [person] = await sql<{ email: string }[]>`select email from team_users where id = ${userId}`;

  if (!person) {
    return { ok: false, error: 'Unknown person.' };
  }

  const { dailyUsd, monthlyUsd } = parsed.limits;

  if (dailyUsd === null && monthlyUsd === null) {
    await sql`delete from member_ai_limits where user_id = ${userId}`;
  } else {
    await sql`
      insert into member_ai_limits (user_id, daily_usd, monthly_usd, updated_by, updated_at)
      values (${userId}, ${dailyUsd}, ${monthlyUsd}, ${admin.id}, now())
      on conflict (user_id) do update set
        daily_usd = excluded.daily_usd,
        monthly_usd = excluded.monthly_usd,
        updated_by = excluded.updated_by,
        updated_at = now()`;
  }

  await audit(sql, {
    actorId: admin.id,
    actorEmail: admin.email,
    action: 'member.ai_limit',
    target: person.email,
    ip: meta.ip,
    detail: { ...parsed.limits },
  });

  return parsed;
}

/**
 * The limits that apply to this person (their own over the organization's), plus what they spent
 * today and this month and what the organization spent this month, in one round trip. Spend on
 * a person's own key never counts.
 */
export async function budgetState(sql: Sql, userId: string) {
  const [budgets, person, [spent]] = await Promise.all([
    loadBudgets(sql),
    loadPersonLimits(sql, userId),
    sql<{ today: unknown; person_month: unknown; month: unknown }[]>`
      select
        coalesce(sum(usd) filter (where user_id = ${userId} and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), 0) as today,
        coalesce(sum(usd) filter (where user_id = ${userId}), 0) as person_month,
        coalesce(sum(usd), 0) as month
      from ai_usage
      where workspace = ${WORKSPACE} and not own_key
        and created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'`,
  ]);

  return {
    budgets: limitsForPerson(budgets, person),
    personTodayUsd: Number(spent?.today ?? 0) || 0,
    personMonthUsd: Number(spent?.person_month ?? 0) || 0,
    workspaceMonthUsd: Number(spent?.month ?? 0) || 0,
  };
}

export interface UsageView {
  month: string;
  summary: UsageSummary;
  budgets: AiBudgets;
  members: number;
  recommendedMonthlyUsd: number;
}

/** This month's usage by person and project, the limits, and a suggested monthly cap. */
export async function usageView(sql: Sql): Promise<UsageView> {
  const [rows, budgets, [{ members, month }]] = await Promise.all([
    sql<
      {
        user_id: string | null;
        user_name: string | null;
        project: string | null;
        project_name: string | null;
        usd: unknown;
        input: unknown;
        output: unknown;
        cache_read: unknown;
        unpriced: unknown;
        requests: unknown;
      }[]
    >`
      select
        a.user_id::text as user_id,
        u.name as user_name,
        a.project,
        (select p.description from team_projects p where p.id = a.project or p.url_id = a.project limit 1) as project_name,
        coalesce(sum(a.usd), 0) as usd,
        sum(a.input) as input,
        sum(a.output) as output,
        sum(a.cache_read) as cache_read,
        coalesce(sum(a.input + a.output) filter (where a.usd is null), 0) as unpriced,
        count(*) as requests
      from ai_usage a
      left join team_users u on u.id = a.user_id
      where a.workspace = ${WORKSPACE}
        and not a.own_key
        and a.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
      group by a.user_id, u.name, a.project`,
    loadBudgets(sql),
    sql<{ members: number; month: string }[]>`
      select
        (select count(*)::int from team_users where not disabled) as members,
        to_char(now() at time zone 'utc', 'FMMonth YYYY') as month`,
  ]);

  const groups: UsageGroupRow[] = rows.map((row) => ({
    userId: row.user_id,
    userName: row.user_name,
    projectId: row.project,
    projectName: row.project_name,
    usd: Number(row.usd) || 0,
    inputTokens: Number(row.input) || 0,
    outputTokens: Number(row.output) || 0,
    cacheReadTokens: Number(row.cache_read) || 0,
    unpricedTokens: Number(row.unpriced) || 0,
    requests: Number(row.requests) || 0,
  }));

  return {
    month,
    summary: summarizeUsage(groups),
    budgets,
    members,
    recommendedMonthlyUsd: recommendedMonthlyUsd(members),
  };
}
