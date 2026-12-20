import type { UsageAnalytics } from '~/lib/.server/team/usage-analytics';
import type { AiBudgets } from '~/lib/team/ai-usage';
import type { Breakdown, Totals } from '~/lib/team/usage-analytics';

/*
 * AI spend in the edition's own units, for an edition that does not show people dollars
 * (Devr Cloud). The edition supplies the rate and every word (`@devr/cloud/usage-units`);
 * here is only the arithmetic on the Usage page's data and the limits. Community shows
 * dollars and uses none of this.
 */

/** Turns a dollar amount of provider cost into units. */
export type ToUnits = (costUsd: number) => number;

/** What an edition supplies to show AI use in its own units. Browser-safe. */
export interface UsageUnits {
  /** From what Edition.unitsFor returns to the units people see. */
  fromMetered(metered: number): number;

  /** The amount a reply's data-usage part carries, when it has one. */
  fromReply(data: unknown): unknown;

  /** An amount in words, with the unit's name. */
  text(amount: number): string;

  words: {
    /** The unit's name, next to a number and as the CSV column. */
    unit: string;
    column: string;
    used: string;
    usedPerDay: string;
    perDay: string;
    limitsHint: string;
    limitError: string;

    /** What the Usage page says it shows: to an admin, and to everyone else. */
    aboutEveryone: string;
    aboutOwn: string;
    settingsSummary: string;
  };
}

const orNull = (value: number | null, units: ToUnits) => (value === null ? null : units(value));

/** The organization's limits in units. */
export function budgetsInUnits(budgets: AiBudgets, units: ToUnits): AiBudgets {
  return {
    perBuildUsd: orNull(budgets.perBuildUsd, units),
    perPersonDailyUsd: orNull(budgets.perPersonDailyUsd, units),
    perPersonMonthlyUsd: orNull(budgets.perPersonMonthlyUsd, units),
    workspaceMonthlyUsd: orNull(budgets.workspaceMonthlyUsd, units),
  };
}

/** The Usage page's data with every amount in units. */
export function analyticsInUnits<T extends UsageAnalytics>(view: T, units: ToUnits): T {
  const totals = <A extends Totals>(entry: A): A => ({
    ...entry,
    usd: units(entry.usd),
    teamUsd: units(entry.teamUsd),
    ownUsd: units(entry.ownUsd),
    cacheSavedUsd: units(entry.cacheSavedUsd),
  });

  const list = (entries: Breakdown[]) => entries.map(totals);
  const { summary, budgets } = view;

  return {
    ...view,
    previousUsd: units(view.previousUsd),
    recommendedMonthlyUsd: units(view.recommendedMonthlyUsd),
    summary: {
      ...summary,
      totals: totals(summary.totals),
      daily: summary.daily.map((day) => ({ ...day, teamUsd: units(day.teamUsd), ownUsd: units(day.ownUsd) })),
      byPerson: list(summary.byPerson),
      byProvider: list(summary.byProvider),
      byModel: list(summary.byModel),
      byProject: list(summary.byProject),
      byTask: list(summary.byTask),
    },
    budgets: budgets && budgetsInUnits(budgets, units),
    people:
      view.people &&
      view.people.map((person) => ({
        ...person,
        todayUsd: units(person.todayUsd),
        monthUsd: units(person.monthUsd),
        ownDailyUsd: orNull(person.ownDailyUsd, units),
        ownMonthlyUsd: orNull(person.ownMonthlyUsd, units),
        dailyUsd: orNull(person.dailyUsd, units),
        monthlyUsd: orNull(person.monthlyUsd, units),
      })),
  };
}

/** Limits are stored in cents of provider cost, up to this much. */
const MAX_LIMIT_USD = 1_000_000;

/**
 * Limits typed in units, as the dollar amounts they are stored in (empty stays
 * empty). Storage is to the cent, so a limit lands on the
 * nearest step of that. Null when one is not a number above zero.
 */
export function limitsFromUnits(input: unknown, units: ToUnits): Record<string, number | null> | null {
  const perUsd = units(1);
  const limits: Record<string, number | null> = {};

  for (const [name, value] of Object.entries(input && typeof input === 'object' ? input : {})) {
    const typed = typeof value === 'string' ? value.replace(/[,\s]/g, '') : value;

    if (typed === null || typed === undefined || typed === '') {
      limits[name] = null;
      continue;
    }

    const usd = Number(typed) / perUsd;

    if (!Number.isFinite(usd) || usd <= 0 || usd > MAX_LIMIT_USD) {
      return null;
    }

    limits[name] = Math.max(0.01, usd);
  }

  return limits;
}

/** What one reply used, from its data-usage parts; null when the server did not say (older replies). */
export function unitsFromParts(parts: readonly unknown[] | undefined, units: UsageUnits): number | null {
  let total: number | null = null;

  for (const part of parts ?? []) {
    const { type, data } = (part ?? {}) as { type?: unknown; data?: unknown };
    const amount = type === 'data-usage' ? units.fromReply(data) : undefined;

    if (typeof amount === 'number' && amount >= 0) {
      total = (total ?? 0) + amount;
    }
  }

  return total;
}
