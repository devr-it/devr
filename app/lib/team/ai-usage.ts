import { cacheReusePercent, formatUsd } from './model-prices';

/*
 * AI spend: what a build has cost so far, the workspace's spending limits, and
 * the monthly summary for Settings → Usage. Shared by the server and the browser.
 *
 * A "build" is everything the AI does for one message from a person: the
 * first reply and every automatic step after it, until they write again.
 */

/* ---------- what one build has cost ---------- */

/** The data-usage part api.chat writes after each request (one or more per reply). */
export interface UsagePartData {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;

  /** Dollars for the priced calls in this request. */
  usd?: number;

  /** Tokens from calls whose model has no known price. */
  unpricedTokens?: number;
}

export interface BuildSpend {
  usd: number;

  /** False when some calls used a model without a known price (their tokens are not in `usd`). */
  priced: boolean;

  /** True when at least one call had a known price. */
  hasPrice: boolean;
  inputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
}

const EMPTY: BuildSpend = {
  usd: 0,
  priced: true,
  hasPrice: false,
  inputTokens: 0,
  cacheReadTokens: 0,
  totalTokens: 0,
};

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function usageData(part: unknown): Record<string, unknown> | null {
  if (!part || typeof part !== 'object' || (part as { type?: unknown }).type !== 'data-usage') {
    return null;
  }

  const data = (part as { data?: unknown }).data;

  return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
}

/** Adds up every data-usage part of one reply. */
export function spendFromParts(parts: readonly unknown[] | undefined): BuildSpend {
  const total = { ...EMPTY };

  let seen = false;

  for (const part of parts ?? []) {
    const data = usageData(part);

    if (!data || typeof data.totalTokens !== 'number') {
      continue;
    }

    seen = true;
    total.inputTokens += num(data.promptTokens);
    total.cacheReadTokens += num(data.cacheReadTokens);
    total.totalTokens += num(data.totalTokens);

    if (typeof data.usd === 'number') {
      total.usd += num(data.usd);
      total.hasPrice = true;
    }

    if (typeof data.usd !== 'number' || num(data.unpricedTokens) > 0) {
      total.priced = false;
    }
  }

  total.usd = Math.round(total.usd * 1e6) / 1e6;

  return seen ? total : EMPTY;
}

type MessageLike = { role: string; parts?: readonly unknown[] };

/** What the current build has cost: the replies after the newest message from the person. */
export function buildSpendFromMessages(messages: readonly MessageLike[]): BuildSpend {
  const lastUser = messages.findLastIndex((message) => message.role === 'user');

  return spendFromParts(messages.slice(lastUser + 1).flatMap((message) => message.parts ?? []));
}

/** "This build so far: $0.84 · 62% reused from cache", or tokens when no price is known. */
export function describeBuildSpend(spend: BuildSpend): string {
  const reuse = cacheReusePercent(spend.inputTokens, spend.cacheReadTokens);
  const reused = reuse > 0 ? ` · ${reuse}% reused from cache` : '';

  if (!spend.hasPrice) {
    return `This build so far: ${spend.totalTokens.toLocaleString('en-US')} tokens${reused}`;
  }

  return `This build so far: ${spend.priced ? '' : 'about '}${formatUsd(spend.usd)}${reused}`;
}

/** A window event: a reply ended, so what the team has spent has changed. */
export const REPLY_FINISHED_EVENT = 'devr:reply-finished';

/* ---------- spending limits ---------- */

export interface AiBudgets {
  /** Soft limit per build: the AI stops and asks before going past it. */
  perBuildUsd: number | null;

  /** Hard cap per person per day (UTC). A person's own limit, when set, replaces it. */
  perPersonDailyUsd: number | null;

  /** Hard cap per person per calendar month (UTC). A person's own limit, when set, replaces it. */
  perPersonMonthlyUsd: number | null;

  /** Hard cap for the whole workspace per calendar month (UTC). */
  workspaceMonthlyUsd: number | null;
}

export const DEFAULT_BUDGETS: AiBudgets = {
  perBuildUsd: 6,
  perPersonDailyUsd: null,
  perPersonMonthlyUsd: null,
  workspaceMonthlyUsd: null,
};

/** Limits set for one person (null = the organization's default). */
export interface PersonLimits {
  dailyUsd: number | null;
  monthlyUsd: number | null;
}

/** The organization's limits with one person's own limits applied. */
export function limitsForPerson(budgets: AiBudgets, person: PersonLimits | null | undefined): AiBudgets {
  return {
    ...budgets,
    perPersonDailyUsd: person?.dailyUsd ?? budgets.perPersonDailyUsd,
    perPersonMonthlyUsd: person?.monthlyUsd ?? budgets.perPersonMonthlyUsd,
  };
}

/** Validates a person's limits from a form. */
export function parsePersonLimits(input: unknown): { ok: true; limits: PersonLimits } | { ok: false; error: string } {
  const source = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const dailyUsd = parseLimit(source.dailyUsd);
  const monthlyUsd = parseLimit(source.monthlyUsd);

  if (dailyUsd === undefined || monthlyUsd === undefined) {
    return { ok: false, error: 'Use a dollar amount above zero, or leave it empty for the organization’s default.' };
  }

  return { ok: true, limits: { dailyUsd, monthlyUsd } };
}

const MAX_LIMIT_USD = 1_000_000;

/** A limit from a form or a row: a positive dollar amount, or null for "no limit". */
export function parseLimit(value: unknown): number | null | undefined {
  if (value === null || value === '' || value === undefined) {
    return null;
  }

  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;

  if (!Number.isFinite(number) || number <= 0 || number > MAX_LIMIT_USD) {
    return undefined;
  }

  return Math.round(number * 100) / 100;
}

/** Validates saved or submitted limits; returns the problem in plain words when one is wrong. */
export function parseBudgets(input: unknown): { ok: true; budgets: AiBudgets } | { ok: false; error: string } {
  const source = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const perBuildUsd = parseLimit(source.perBuildUsd);
  const perPersonDailyUsd = parseLimit(source.perPersonDailyUsd);
  const perPersonMonthlyUsd = parseLimit(source.perPersonMonthlyUsd);
  const workspaceMonthlyUsd = parseLimit(source.workspaceMonthlyUsd);

  if (
    perBuildUsd === undefined ||
    perPersonDailyUsd === undefined ||
    perPersonMonthlyUsd === undefined ||
    workspaceMonthlyUsd === undefined
  ) {
    return { ok: false, error: 'Use a dollar amount above zero, or leave it empty for no limit.' };
  }

  return { ok: true, budgets: { perBuildUsd, perPersonDailyUsd, perPersonMonthlyUsd, workspaceMonthlyUsd } };
}

/** A sensible monthly cap to suggest: about one large app per person per month, at least $50. */
export function recommendedMonthlyUsd(members: number): number {
  return Math.max(50, Math.ceil((Math.max(1, members) * 40) / 10) * 10);
}

/** What a finished app usually costs in AI, for admins setting up a workspace. */
export const TYPICAL_APP_COST =
  'A finished app usually costs $3–$10 in AI, and a large one with many rounds of changes can reach $10–$40. Most of a long build’s prompt is reused from the cache, which costs a tenth of the normal price.';

export type BudgetKind = 'build' | 'daily' | 'person-monthly' | 'monthly';

export interface BudgetBlock {
  kind: BudgetKind;
  spentUsd: number;
  limitUsd: number;
  message: string;

  /** The per-build limit's amounts as this edition words them. */
  amounts?: BudgetPauseData['amounts'];
}

export interface SpendSoFar {
  buildUsd: number;
  personTodayUsd: number;

  /** Optional for callers written before per-person monthly limits; treated as 0. */
  personMonthUsd?: number;
  workspaceMonthUsd: number;
}

/** "Keep going? This has used $6.00 so far." (The edition may word the amount its own way.) */
export function keepGoingMessage(spent: string) {
  return `Keep going? This has used ${spent} so far.`;
}

/**
 * Whether a model call may start. The monthly and daily caps stop new work;
 * the per-build limit pauses a build and asks the person before going on.
 * `amount` words a dollar cost the way this edition shows spending.
 */
export function checkBudgets(
  budgets: AiBudgets,
  spent: SpendSoFar,
  amount: (usd: number) => string = formatUsd,
): BudgetBlock | null {
  if (budgets.workspaceMonthlyUsd !== null && spent.workspaceMonthUsd >= budgets.workspaceMonthlyUsd) {
    return {
      kind: 'monthly',
      spentUsd: spent.workspaceMonthUsd,
      limitUsd: budgets.workspaceMonthlyUsd,
      message: `Your workspace has used this month’s AI budget of ${amount(budgets.workspaceMonthlyUsd)}. An admin can raise it in Settings → Usage.`,
    };
  }

  const personMonthlyUsd = budgets.perPersonMonthlyUsd ?? null;

  if (personMonthlyUsd !== null && (spent.personMonthUsd ?? 0) >= personMonthlyUsd) {
    return {
      kind: 'person-monthly',
      spentUsd: spent.personMonthUsd ?? 0,
      limitUsd: personMonthlyUsd,
      message: `You’ve used your AI budget of ${amount(personMonthlyUsd)} for this month. It resets on the 1st, or an admin can raise it in Settings → Usage.`,
    };
  }

  if (budgets.perPersonDailyUsd !== null && spent.personTodayUsd >= budgets.perPersonDailyUsd) {
    return {
      kind: 'daily',
      spentUsd: spent.personTodayUsd,
      limitUsd: budgets.perPersonDailyUsd,
      message: `You’ve used today’s AI budget of ${amount(budgets.perPersonDailyUsd)}. It resets tomorrow, or an admin can raise it in Settings → Usage.`,
    };
  }

  if (budgets.perBuildUsd !== null && spent.buildUsd >= budgets.perBuildUsd) {
    return {
      kind: 'build',
      spentUsd: spent.buildUsd,
      limitUsd: budgets.perBuildUsd,
      message: keepGoingMessage(amount(spent.buildUsd)),
      amounts: { spent: amount(spent.buildUsd), limit: amount(budgets.perBuildUsd) },
    };
  }

  return null;
}

/** The data part that pauses a build and offers Continue. */
export interface BudgetPauseData {
  type: 'budget';
  spentUsd: number;
  limitUsd: number;

  /** The same amounts in the edition’s own words; without them they are shown in dollars. */
  amounts?: { spent: string; limit: string };
}

export function budgetPauseFromParts(parts: readonly unknown[] | undefined): BudgetPauseData | null {
  let pause: BudgetPauseData | null = null;

  for (const part of parts ?? []) {
    if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'data-budget') {
      const data = (part as { data?: Partial<BudgetPauseData> }).data;

      if (data && typeof data.spentUsd === 'number' && typeof data.limitUsd === 'number') {
        pause = { type: 'budget', spentUsd: data.spentUsd, limitUsd: data.limitUsd };

        if (typeof data.amounts?.spent === 'string' && typeof data.amounts.limit === 'string') {
          pause.amounts = { spent: data.amounts.spent, limit: data.amounts.limit };
        }
      }
    }
  }

  return pause;
}

/** What the Continue button sends. */
export const CONTINUE_BUILD_TEXT = 'Keep going with the build.';

/* ---------- monthly summary (Settings → Usage) ---------- */

/** One group of usage rows for the month: one person on one project. */
export interface UsageGroupRow {
  userId: string | null;
  userName: string | null;
  projectId: string | null;
  projectName: string | null;
  usd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  unpricedTokens: number;
  requests: number;
}

export interface UsageLine {
  id: string | null;
  name: string;
  usd: number;
  tokens: number;
  cacheReusePercent: number;
}

export interface UsageSummary {
  totalUsd: number;
  totalTokens: number;
  unpricedTokens: number;
  cacheReusePercent: number;
  requests: number;
  byPerson: UsageLine[];
  byProject: UsageLine[];
  topProjects: UsageLine[];
}

type Bucket = { name: string; usd: number; input: number; output: number; cacheRead: number };

function lines(buckets: Map<string, Bucket>): UsageLine[] {
  return [...buckets.entries()]
    .map(([id, bucket]) => ({
      id: id === '' ? null : id,
      name: bucket.name,
      usd: Math.round(bucket.usd * 100) / 100,
      tokens: bucket.input + bucket.output,
      cacheReusePercent: cacheReusePercent(bucket.input, bucket.cacheRead),
    }))
    .sort((a, b) => b.usd - a.usd || b.tokens - a.tokens || a.name.localeCompare(b.name));
}

/** Rolls the month's rows up by person and by project. */
export function summarizeUsage(rows: readonly UsageGroupRow[], topCount = 5): UsageSummary {
  const people = new Map<string, Bucket>();
  const projects = new Map<string, Bucket>();

  let usd = 0;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let unpriced = 0;
  let requests = 0;

  const add = (map: Map<string, Bucket>, id: string, name: string, row: UsageGroupRow) => {
    const bucket = map.get(id) ?? { name, usd: 0, input: 0, output: 0, cacheRead: 0 };
    bucket.usd += num(row.usd);
    bucket.input += num(row.inputTokens);
    bucket.output += num(row.outputTokens);
    bucket.cacheRead += num(row.cacheReadTokens);
    map.set(id, bucket);
  };

  for (const row of rows) {
    usd += num(row.usd);
    input += num(row.inputTokens);
    output += num(row.outputTokens);
    cacheRead += num(row.cacheReadTokens);
    unpriced += num(row.unpricedTokens);
    requests += num(row.requests);

    add(people, row.userId ?? '', row.userName || (row.userId ? 'Former member' : 'Unknown'), row);
    add(projects, row.projectId ?? '', row.projectName || (row.projectId ? 'Untitled project' : 'No project'), row);
  }

  const byProject = lines(projects);

  return {
    totalUsd: Math.round(usd * 100) / 100,
    totalTokens: input + output,
    unpricedTokens: unpriced,
    cacheReusePercent: cacheReusePercent(input, cacheRead),
    requests,
    byPerson: lines(people),
    byProject,
    topProjects: byProject.filter((line) => line.id !== null).slice(0, topCount),
  };
}
