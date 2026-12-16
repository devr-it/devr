import { loadAllPersonLimits, loadBudgets, WORKSPACE } from './ai-usage';
import type { TeamUser } from './auth';
import type { Sql } from './sql';
import { limitsForPerson, recommendedMonthlyUsd, type AiBudgets } from '~/lib/team/ai-usage';
import { isAdminRole } from '~/lib/team/roles';
import {
  previousRange,
  summarizeAnalytics,
  type AnalyticsQuery,
  type AnalyticsRow,
  type AnalyticsSummary,
} from '~/lib/team/usage-analytics';

/*
 * Server side of the usage analytics (Settings → Usage). Admins and the owner see the whole
 * organization; everyone else sees only their own use. Only token counts and dollars are
 * stored, never what people wrote.
 */

export interface PersonRow {
  id: string;
  name: string;
  email: string;
  role: string;
  disabled: boolean;

  /** Spent on the organization's key today and this month (UTC). */
  todayUsd: number;
  monthUsd: number;

  /** Their own limits (null = the organization's default) and what actually applies. */
  ownDailyUsd: number | null;
  ownMonthlyUsd: number | null;
  dailyUsd: number | null;
  monthlyUsd: number | null;
}

export interface UsageAnalytics {
  query: AnalyticsQuery;
  scope: 'organization' | 'self';
  summary: AnalyticsSummary;
  previousUsd: number;

  /** Filter choices that have data in the range. */
  options: { people: Array<{ id: string; name: string }>; providers: string[]; models: string[] };

  /** Admins only: limits and everyone's spend against them. */
  budgets: AiBudgets | null;
  people: PersonRow[] | null;
  members: number;
  recommendedMonthlyUsd: number;
}

const dayStart = (day: string) => `${day}T00:00:00Z`;

function nextDay(day: string): string {
  return new Date(Date.parse(dayStart(day)) + 86_400_000).toISOString();
}

export async function loadRows(sql: Sql, query: AnalyticsQuery): Promise<AnalyticsRow[]> {
  const rows = await sql<
    {
      day: string;
      user_id: string | null;
      user_name: string | null;
      provider: string;
      model: string;
      project: string | null;
      project_name: string | null;
      task: string;
      own_key: boolean;
      usd: unknown;
      input: unknown;
      output: unknown;
      cache_read: unknown;
      cache_write: unknown;
      unpriced: unknown;
      requests: unknown;
    }[]
  >`
    select
      to_char(a.created_at at time zone 'utc', 'YYYY-MM-DD') as day,
      a.user_id::text as user_id,
      u.name as user_name,
      a.provider,
      a.model,
      a.project,
      (select p.description from team_projects p where p.id::text = a.project or p.url_id = a.project limit 1) as project_name,
      a.task,
      a.own_key,
      coalesce(sum(a.usd), 0) as usd,
      sum(a.input) as input,
      sum(a.output) as output,
      sum(a.cache_read) as cache_read,
      sum(a.cache_write) as cache_write,
      coalesce(sum(a.input + a.output) filter (where a.usd is null), 0) as unpriced,
      count(*) as requests
    from ai_usage a
    left join team_users u on u.id = a.user_id
    where a.workspace = ${WORKSPACE}
      and a.created_at >= ${dayStart(query.from)}::timestamptz
      and a.created_at < ${nextDay(query.to)}::timestamptz
      ${query.source === 'team' ? sql`and not a.own_key` : query.source === 'own' ? sql`and a.own_key` : sql``}
      ${query.person ? sql`and a.user_id = ${query.person}` : sql``}
      ${query.provider ? sql`and a.provider = ${query.provider}` : sql``}
      ${query.model ? sql`and a.model = ${query.model}` : sql``}
    group by 1, 2, 3, 4, 5, 6, 7, 8, 9
    order by 1`;

  return rows.map((row) => ({
    day: row.day,
    userId: row.user_id,
    userName: row.user_name,
    provider: row.provider,
    model: row.model,
    projectId: row.project,
    projectName: row.project_name,
    task: row.task,
    ownKey: row.own_key,
    usd: Number(row.usd) || 0,
    input: Number(row.input) || 0,
    output: Number(row.output) || 0,
    cacheRead: Number(row.cache_read) || 0,
    cacheWrite: Number(row.cache_write) || 0,
    unpricedTokens: Number(row.unpriced) || 0,
    requests: Number(row.requests) || 0,
  }));
}

/** Members only ever see themselves, whatever the URL asks for. */
export function scopedQuery(user: TeamUser, query: AnalyticsQuery): AnalyticsQuery {
  return isAdminRole(user.role) ? query : { ...query, person: user.id };
}

async function peopleRows(sql: Sql, budgets: AiBudgets): Promise<PersonRow[]> {
  const [users, limits] = await Promise.all([
    sql<{ id: string; name: string; email: string; role: string; disabled: boolean; today: unknown; month: unknown }[]>`
      select
        u.id::text as id, u.name, u.email, u.role, u.disabled,
        coalesce(sum(a.usd) filter (where a.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), 0) as today,
        coalesce(sum(a.usd), 0) as month
      from team_users u
      left join ai_usage a
        on a.user_id = u.id and not a.own_key and a.workspace = ${WORKSPACE}
        and a.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
      group by u.id
      order by u.disabled, month desc, u.name`,
    loadAllPersonLimits(sql),
  ]);

  return users.map((user) => {
    const own = limits.get(user.id) ?? null;
    const applied = limitsForPerson(budgets, own);

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      disabled: user.disabled,
      todayUsd: Number(user.today) || 0,
      monthUsd: Number(user.month) || 0,
      ownDailyUsd: own?.dailyUsd ?? null,
      ownMonthlyUsd: own?.monthlyUsd ?? null,
      dailyUsd: applied.perPersonDailyUsd,
      monthlyUsd: applied.perPersonMonthlyUsd,
    };
  });
}

export async function usageAnalytics(sql: Sql, user: TeamUser, requested: AnalyticsQuery): Promise<UsageAnalytics> {
  const admin = isAdminRole(user.role);
  const query = scopedQuery(user, requested);
  const previous = previousRange(query);

  // Filter choices come from the whole range (ignoring the other filters), so picking one never hides the rest.
  const optionsQuery: AnalyticsQuery = {
    ...query,
    provider: null,
    model: null,
    source: 'all',
    person: admin ? null : user.id,
  };

  const [rows, optionRows, previousRows, budgets, [{ members }]] = await Promise.all([
    loadRows(sql, query),
    loadRows(sql, optionsQuery),
    loadRows(sql, { ...query, ...previous }),
    loadBudgets(sql),
    sql<{ members: number }[]>`select count(*)::int as members from team_users where not disabled`,
  ]);

  const people = new Map<string, string>();
  const providers = new Set<string>();
  const models = new Set<string>();

  for (const row of optionRows) {
    if (row.userId) {
      people.set(row.userId, row.userName ?? 'Former member');
    }

    providers.add(row.provider);
    models.add(row.model);
  }

  return {
    query,
    scope: admin ? 'organization' : 'self',
    summary: summarizeAnalytics(rows, query),
    previousUsd: Math.round(previousRows.reduce((sum, row) => sum + row.usd, 0) * 10_000) / 10_000,
    options: {
      people: [...people.entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'en')),
      providers: [...providers].sort(),
      models: [...models].sort(),
    },
    budgets: admin ? budgets : null,
    people: admin ? await peopleRows(sql, budgets) : null,
    members,
    recommendedMonthlyUsd: recommendedMonthlyUsd(members),
  };
}
