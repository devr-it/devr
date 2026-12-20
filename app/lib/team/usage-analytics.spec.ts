import { describe, expect, it } from 'vitest';
import {
  analyticsCsv,
  parseAnalyticsQuery,
  percentChange,
  previousRange,
  rangeDays,
  rowsWithoutModels,
  summarizeAnalytics,
  withoutModels,
  type AnalyticsRow,
} from './usage-analytics';

const NOW = new Date('2026-12-15T13:00:00Z');

function row(change: Partial<AnalyticsRow>): AnalyticsRow {
  return {
    day: '2026-12-14',
    userId: 'u1',
    userName: 'Mona',
    provider: 'Anthropic',
    model: 'claude-sonnet-5-5',
    projectId: 'p1',
    projectName: 'Booking app',
    task: 'build',
    ownKey: false,
    usd: 1,
    input: 1000,
    output: 100,
    cacheRead: 0,
    cacheWrite: 0,
    unpricedTokens: 0,
    requests: 1,
    ...change,
  };
}

describe('parseAnalyticsQuery', () => {
  it('defaults to the last 30 days, everything', () => {
    const query = parseAnalyticsQuery(new URLSearchParams(), NOW);

    expect(query).toMatchObject({ preset: '30d', from: '2026-11-16', to: '2026-12-15', source: 'all', person: null });
    expect(rangeDays(query)).toBe(30);
  });

  it('reads presets, sources and filters, and drops anything malformed', () => {
    expect(parseAnalyticsQuery(new URLSearchParams('range=month'), NOW)).toMatchObject({ from: '2026-12-01' });
    expect(parseAnalyticsQuery(new URLSearchParams('range=7d&source=own'), NOW)).toMatchObject({
      from: '2026-12-09',
      source: 'own',
    });
    expect(parseAnalyticsQuery(new URLSearchParams('person=not-a-uuid&source=x'), NOW)).toMatchObject({
      person: null,
      source: 'all',
    });
  });

  it('keeps custom dates inside today and a year', () => {
    expect(parseAnalyticsQuery(new URLSearchParams('range=custom&from=2026-12-01&to=2027-01-10'), NOW)).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-15',
    });
    expect(rangeDays(parseAnalyticsQuery(new URLSearchParams('range=custom&from=2020-01-01&to=2026-12-15'), NOW))).toBe(
      366,
    );
  });

  it('gives the same number of days just before for comparison', () => {
    expect(previousRange({ from: '2026-12-09', to: '2026-12-15' })).toEqual({ from: '2026-12-02', to: '2026-12-08' });
  });
});

describe('summarizeAnalytics', () => {
  const range = { from: '2026-12-13', to: '2026-12-15' };

  it('splits the organization’s key from own keys, fills empty days and sorts breakdowns by spend', () => {
    const summary = summarizeAnalytics(
      [
        row({}),
        row({ day: '2026-12-15', userId: 'u2', userName: 'Omar', ownKey: true, usd: 3, provider: 'OpenRouter' }),
        row({ day: '2026-12-15', task: 'fix', usd: 0.5 }),
      ],
      range,
    );

    expect(summary.totals).toMatchObject({ usd: 4.5, teamUsd: 1.5, ownUsd: 3, requests: 3 });
    expect(summary.daily.map((point) => point.day)).toEqual(['2026-12-13', '2026-12-14', '2026-12-15']);
    expect(summary.daily[0]).toMatchObject({ teamUsd: 0, ownUsd: 0 });
    expect(summary.daily[2]).toMatchObject({ teamUsd: 0.5, ownUsd: 3 });
    expect(summary.byPerson.map((entry) => entry.label)).toEqual(['Omar', 'Mona']);
    expect(summary.byProvider.map((entry) => entry.key)).toEqual(['OpenRouter', 'Anthropic']);
    expect(summary.byTask.map((entry) => entry.label)).toEqual(['Building', 'Fixing']);
    expect(summary.activePeople).toBe(2);
  });

  it('counts what the cache saved at the model’s price', () => {
    const summary = summarizeAnalytics([row({ cacheRead: 1_000_000 })], range);

    // Sonnet 5.5: $2 fresh input vs $0.10 cached, per million.
    expect(summary.totals.cacheSavedUsd).toBeCloseTo(1.9, 4);
  });

  it('names rows from removed people and projects plainly', () => {
    const summary = summarizeAnalytics(
      [row({ userId: null, userName: null, projectId: null, projectName: null })],
      range,
    );

    expect(summary.byPerson[0].label).toBe('Former member');
    expect(summary.byProject[0].label).toBe('No project');
    expect(summary.activePeople).toBe(0);
  });
});

describe('percentChange and CSV', () => {
  it('compares with the period before, or says nothing when there was none', () => {
    expect(percentChange(15, 10)).toBe(50);
    expect(percentChange(5, 0)).toBeNull();
  });

  it('writes a CSV that spreadsheets can’t mistake for formulas', () => {
    const csv = analyticsCsv([row({ projectName: '=HYPERLINK("x")', userName: 'Mona, Jr.' })]);
    const [header, line] = csv.split('\n');

    expect(header.startsWith('day,person,service,model')).toBe(true);
    expect(line).toContain('"Mona, Jr."');
    expect(line).toContain(`"'=HYPERLINK(""x"")"`);
    expect(line).toContain('organization');
    expect(header).toContain(',usd,');
  });

  it('has the edition’s units instead of dollars when it has them', () => {
    const [header, line] = analyticsCsv([row({ usd: 1.5 })], (usd) => usd * 200, 'points').split('\n');
    const at = header.split(',').indexOf('points');

    expect(header).not.toContain('usd');
    expect(line.split(',')[at]).toBe('300');
  });
});

describe('usage as a Devr Cloud customer sees it', () => {
  const range = { from: '2026-12-13', to: '2026-12-15' };

  it('has no service or model, but keeps people, projects and kinds of work', () => {
    const summary = summarizeAnalytics([row({})], range);
    const view = withoutModels({ summary, options: { people: [], providers: ['Anthropic'], models: ['claude-x'] } });

    expect(view.summary.byProvider).toEqual([]);
    expect(view.summary.byModel).toEqual([]);
    expect(view.options).toMatchObject({ providers: [], models: [] });
    expect(view.summary.byPerson).toEqual(summary.byPerson);
    expect(view.summary.byProject).toEqual(summary.byProject);
    expect(view.summary.byTask).toEqual(summary.byTask);
    expect(summary.byModel.length).toBeGreaterThan(0);
  });

  it('leaves the service and model out of the CSV too', () => {
    const csv = analyticsCsv(rowsWithoutModels([row({ provider: 'Anthropic', model: 'claude-x' })]));

    expect(csv).not.toMatch(/Anthropic|claude-x/);
  });
});
