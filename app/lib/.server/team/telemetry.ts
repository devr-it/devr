import type { Sql } from './sql';
import {
  summarize,
  TIMING_METRICS,
  type BuildTiming,
  type TimingMetric,
  type TimingSummary,
} from '~/lib/team/build-timing';

/*
 * Build timings: numbers only. No user, project or text is stored, so the
 * table says how fast Devr feels without saying who built what.
 */

/** How far back the summary looks, and how many builds it reads at most. */
export const SUMMARY_DAYS = 30;
export const SUMMARY_LIMIT = 2000;

let ready: Promise<void> | undefined;

function ensureTable(sql: Sql) {
  ready ??= sql`
    create table if not exists team_build_timings (
      id bigserial primary key,
      first_file_ms integer,
      preview_ms integer,
      done_ms integer not null,
      first_build boolean not null default false,
      created_at timestamptz not null default now()
    )`.then(
    () => undefined,
    (error) => {
      ready = undefined;
      throw error;
    },
  );

  return ready;
}

export async function recordBuildTiming(sql: Sql, timing: BuildTiming): Promise<void> {
  await ensureTable(sql);
  await sql`
    insert into team_build_timings (first_file_ms, preview_ms, done_ms, first_build)
    values (${timing.firstFileMs}, ${timing.previewMs}, ${timing.doneMs}, ${timing.firstBuild})`;
}

export interface TimingRow {
  first_file_ms: number | null;
  preview_ms: number | null;
  done_ms: number;
  first_build: boolean;
}

export type TimingReport = Record<'all' | 'firstBuild', Record<TimingMetric, TimingSummary>>;

/** Median and 90th percentile of each timing, for every build and for first builds only. */
export function timingReport(rows: TimingRow[]): TimingReport {
  const column: Record<TimingMetric, keyof TimingRow> = {
    firstFileMs: 'first_file_ms',
    previewMs: 'preview_ms',
    doneMs: 'done_ms',
  };

  const report = (subset: TimingRow[]) =>
    Object.fromEntries(
      TIMING_METRICS.map(({ key }) => [key, summarize(subset.map((row) => row[column[key]] as number | null))]),
    ) as Record<TimingMetric, TimingSummary>;

  return { all: report(rows), firstBuild: report(rows.filter((row) => row.first_build)) };
}

export async function buildTimingReport(sql: Sql): Promise<TimingReport> {
  await ensureTable(sql);

  const rows = await sql<TimingRow[]>`
    select first_file_ms, preview_ms, done_ms, first_build
    from team_build_timings
    where created_at > now() - make_interval(days => ${SUMMARY_DAYS})
    order by created_at desc
    limit ${SUMMARY_LIMIT}`;

  return timingReport(rows);
}
