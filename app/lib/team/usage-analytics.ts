import { CACHE_READ_MULTIPLIER, priceFor } from './model-prices';

/*
 * AI usage analytics (Settings → Usage): spend and tokens over a date range, by day, person,
 * service, model, project and kind of work, split between the organization's key and people's
 * own keys. The server sends grouped rows; this file rolls them up. Shared by server and browser.
 * Days are UTC.
 */

export type UsageSource = 'all' | 'team' | 'own';
export type RangePreset = '7d' | '30d' | 'month' | '90d' | 'custom';

export interface AnalyticsQuery {
  preset: RangePreset;

  /** Inclusive first day, YYYY-MM-DD (UTC). */
  from: string;

  /** Inclusive last day, YYYY-MM-DD (UTC). */
  to: string;
  source: UsageSource;
  person: string | null;
  provider: string | null;
  model: string | null;
}

const DAY_MS = 86_400_000;
const MAX_DAYS = 366;

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseDay(value: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }

  const date = new Date(`${value}T00:00:00Z`);

  return Number.isNaN(date.getTime()) ? null : date;
}

function clean(value: string | null, max = 200): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed ? trimmed.slice(0, max) : null;
}

/** Reads the filters from a URL's search params; anything missing or wrong falls back to the last 30 days. */
export function parseAnalyticsQuery(params: URLSearchParams, now = new Date()): AnalyticsQuery {
  const today = new Date(`${isoDay(now)}T00:00:00Z`);
  const presetParam = params.get('range');

  const preset: RangePreset =
    presetParam === '7d' || presetParam === 'month' || presetParam === '90d' || presetParam === 'custom'
      ? presetParam
      : '30d';

  let from: Date;
  let to = today;

  if (preset === '7d') {
    from = new Date(today.getTime() - 6 * DAY_MS);
  } else if (preset === '90d') {
    from = new Date(today.getTime() - 89 * DAY_MS);
  } else if (preset === 'month') {
    from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  } else if (preset === 'custom') {
    const start = parseDay(params.get('from'));
    const end = parseDay(params.get('to'));

    to = end && end <= today ? end : today;
    from = start && start <= to ? start : new Date(to.getTime() - 29 * DAY_MS);

    if ((to.getTime() - from.getTime()) / DAY_MS + 1 > MAX_DAYS) {
      from = new Date(to.getTime() - (MAX_DAYS - 1) * DAY_MS);
    }
  } else {
    from = new Date(today.getTime() - 29 * DAY_MS);
  }

  const sourceParam = params.get('source');
  const source: UsageSource = sourceParam === 'team' || sourceParam === 'own' ? sourceParam : 'all';
  const person = clean(params.get('person'), 36);

  return {
    preset,
    from: isoDay(from),
    to: isoDay(to),
    source,
    person: person && /^[0-9a-f-]{36}$/i.test(person) ? person : null,
    provider: clean(params.get('provider'), 64),
    model: clean(params.get('model')),
  };
}

/** Number of days in the range, both ends included. */
export function rangeDays(query: Pick<AnalyticsQuery, 'from' | 'to'>): number {
  return Math.round((Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)) / DAY_MS) + 1;
}

/** The same number of days just before the range, for "vs previous period". */
export function previousRange(query: Pick<AnalyticsQuery, 'from' | 'to'>): { from: string; to: string } {
  const days = rangeDays(query);
  const start = Date.parse(`${query.from}T00:00:00Z`);

  return { from: isoDay(new Date(start - days * DAY_MS)), to: isoDay(new Date(start - DAY_MS)) };
}

/** One group of ai_usage rows from the server. */
export interface AnalyticsRow {
  day: string;
  userId: string | null;
  userName: string | null;
  provider: string;
  model: string;
  projectId: string | null;
  projectName: string | null;
  task: string;
  ownKey: boolean;
  usd: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  unpricedTokens: number;
  requests: number;
}

export interface Totals {
  usd: number;
  teamUsd: number;
  ownUsd: number;
  input: number;
  output: number;
  cacheRead: number;

  /** What reading from the cache saved compared with sending the same tokens fresh. */
  cacheSavedUsd: number;
  unpricedTokens: number;
  requests: number;
}

export interface Breakdown extends Totals {
  key: string;
  label: string;

  /** For models: the service it ran on. */
  detail?: string;
}

export interface DayPoint {
  day: string;
  teamUsd: number;
  ownUsd: number;
  tokens: number;
  requests: number;
}

export interface AnalyticsSummary {
  totals: Totals;
  daily: DayPoint[];
  byPerson: Breakdown[];
  byProvider: Breakdown[];
  byModel: Breakdown[];
  byProject: Breakdown[];
  byTask: Breakdown[];
  activePeople: number;
}

const TASK_LABELS: Record<string, string> = {
  build: 'Building',
  plan: 'Planning',
  fix: 'Fixing',
  summary: 'Summaries',
  context: 'Picking files',
  skills: 'Picking skills',
  enhance: 'Improving prompts',
  brief: 'Product briefs',
  'qa-plan': 'Planning app checks',
  suggest: 'Next-step suggestions',
  'hub-draft': 'Hub drafts',
  'hub-studio': 'Design System Studio',
};

export function taskLabel(task: string): string {
  return TASK_LABELS[task] ?? task.charAt(0).toUpperCase() + task.slice(1);
}

function emptyTotals(): Totals {
  return {
    usd: 0,
    teamUsd: 0,
    ownUsd: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheSavedUsd: 0,
    unpricedTokens: 0,
    requests: 0,
  };
}

function n(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Dollars saved by cache reads in a row: those tokens at the fresh input price, minus what was paid. */
export function cacheSavings(row: Pick<AnalyticsRow, 'provider' | 'model' | 'cacheRead'>): number {
  const price = priceFor(row.provider, row.model);

  if (!price || row.cacheRead <= 0) {
    return 0;
  }

  const readPrice = price.cacheRead || price.input * CACHE_READ_MULTIPLIER;

  return Math.max(0, (n(row.cacheRead) * (price.input - readPrice)) / 1_000_000);
}

function add(totals: Totals, row: AnalyticsRow, saved: number) {
  const usd = n(row.usd);
  totals.usd += usd;

  if (row.ownKey) {
    totals.ownUsd += usd;
  } else {
    totals.teamUsd += usd;
  }

  totals.input += n(row.input);
  totals.output += n(row.output);
  totals.cacheRead += n(row.cacheRead);
  totals.cacheSavedUsd += saved;
  totals.unpricedTokens += n(row.unpricedTokens);
  totals.requests += n(row.requests);
}

function round(totals: Totals): Totals {
  const cents = (value: number) => Math.round(value * 10_000) / 10_000;

  return {
    ...totals,
    usd: cents(totals.usd),
    teamUsd: cents(totals.teamUsd),
    ownUsd: cents(totals.ownUsd),
    cacheSavedUsd: cents(totals.cacheSavedUsd),
  };
}

function sorted(map: Map<string, Breakdown>): Breakdown[] {
  return [...map.values()]
    .map((entry) => ({ ...entry, ...round(entry) }))
    .sort((a, b) => b.usd - a.usd || b.input + b.output - (a.input + a.output) || a.label.localeCompare(b.label, 'en'));
}

/** Rolls grouped rows up into totals, a daily series (every day of the range, gaps as zero) and breakdowns. */
export function summarizeAnalytics(
  rows: readonly AnalyticsRow[],
  range: { from: string; to: string },
): AnalyticsSummary {
  const totals = emptyTotals();
  const days = new Map<string, DayPoint>();
  const people = new Map<string, Breakdown>();
  const providers = new Map<string, Breakdown>();
  const models = new Map<string, Breakdown>();
  const projects = new Map<string, Breakdown>();
  const tasks = new Map<string, Breakdown>();

  const bucket = (map: Map<string, Breakdown>, key: string, label: string, detail?: string) => {
    let entry = map.get(key);

    if (!entry) {
      entry = { key, label, detail, ...emptyTotals() };
      map.set(key, entry);
    }

    return entry;
  };

  for (let day = Date.parse(`${range.from}T00:00:00Z`); day <= Date.parse(`${range.to}T00:00:00Z`); day += DAY_MS) {
    const key = isoDay(new Date(day));
    days.set(key, { day: key, teamUsd: 0, ownUsd: 0, tokens: 0, requests: 0 });
  }

  for (const row of rows) {
    const saved = cacheSavings(row);
    add(totals, row, saved);

    const point = days.get(row.day);

    if (point) {
      if (row.ownKey) {
        point.ownUsd += n(row.usd);
      } else {
        point.teamUsd += n(row.usd);
      }

      point.tokens += n(row.input) + n(row.output);
      point.requests += n(row.requests);
    }

    add(bucket(people, row.userId ?? '', row.userName ?? 'Former member'), row, saved);
    add(bucket(providers, row.provider, row.provider), row, saved);
    add(bucket(models, `${row.provider}:${row.model}`, row.model, row.provider), row, saved);
    add(
      bucket(projects, row.projectId ?? '', row.projectName ?? (row.projectId ? 'Untitled project' : 'No project')),
      row,
      saved,
    );
    add(bucket(tasks, row.task, taskLabel(row.task)), row, saved);
  }

  const daily = [...days.values()].map((point) => ({
    ...point,
    teamUsd: Math.round(point.teamUsd * 10_000) / 10_000,
    ownUsd: Math.round(point.ownUsd * 10_000) / 10_000,
  }));

  return {
    totals: round(totals),
    daily,
    byPerson: sorted(people),
    byProvider: sorted(providers),
    byModel: sorted(models),
    byProject: sorted(projects),
    byTask: sorted(tasks),
    activePeople: [...people.keys()].filter((key) => key !== '').length,
  };
}

/** Percent change from `previous` to `current`, or null when there was nothing before. */
export function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) {
    return null;
  }

  return Math.round(((current - previous) / previous) * 100);
}

/**
 * Usage as a customer of Devr Cloud sees it: the platform picks the AI, so which service and model
 * ran is not theirs to see (Devr's own admin view keeps it). People, projects and work stay.
 */
export function withoutModels<
  T extends { summary: AnalyticsSummary; options: { providers: string[]; models: string[] } },
>(view: T): T {
  return {
    ...view,
    summary: { ...view.summary, byProvider: [], byModel: [] },
    options: { ...view.options, providers: [], models: [] },
  };
}

/** The CSV rows without the service and model, for the same customers. */
export function rowsWithoutModels(rows: readonly AnalyticsRow[]): AnalyticsRow[] {
  return rows.map((row) => ({ ...row, provider: '', model: '' }));
}

/**
 * CSV of the grouped rows (one line per day, person, service, model, project and kind of work).
 * With `units` the amounts are in the edition's units, under the column `unitName`, instead of dollars.
 */
export function analyticsCsv(
  rows: readonly AnalyticsRow[],
  units?: ((costUsd: number) => number) | null,
  unitName = 'units',
): string {
  const escape = (value: string | number | boolean | null) => {
    const text = value === null ? '' : String(value);
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;

    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };

  const header = [
    'day',
    'person',
    'service',
    'model',
    'project',
    'work',
    'paid_by',
    units ? unitName : 'usd',
    'input_tokens',
    'output_tokens',
    'cache_read_tokens',
    'cache_write_tokens',
    'requests',
  ];

  const lines = rows.map((row) =>
    [
      row.day,
      row.userName ?? '',
      row.provider,
      row.model,
      row.projectName ?? row.projectId ?? '',
      taskLabel(row.task),
      row.ownKey ? 'own key' : 'organization',
      units ? Math.round(units(n(row.usd)) * 100) / 100 : Math.round(n(row.usd) * 1_000_000) / 1_000_000,
      row.input,
      row.output,
      row.cacheRead,
      row.cacheWrite,
      row.requests,
    ]
      .map(escape)
      .join(','),
  );

  return [header.join(','), ...lines].join('\n');
}
