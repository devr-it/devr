import { describe, expect, it } from 'vitest';
import {
  limitsForPerson,
  parsePersonLimits,
  budgetPauseFromParts,
  buildSpendFromMessages,
  checkBudgets,
  DEFAULT_BUDGETS,
  describeBuildSpend,
  parseBudgets,
  recommendedMonthlyUsd,
  spendFromParts,
  summarizeUsage,
  type UsageGroupRow,
} from './ai-usage';

const usagePart = (data: Record<string, unknown>) => ({ type: 'data-usage', data });

describe('build spend', () => {
  it('adds up every usage part of a reply', () => {
    const spend = spendFromParts([
      { type: 'text', text: 'hi' },
      usagePart({ promptTokens: 1000, completionTokens: 100, totalTokens: 1100, cacheReadTokens: 600, usd: 0.5 }),
      usagePart({ promptTokens: 1000, completionTokens: 100, totalTokens: 1100, cacheReadTokens: 800, usd: 0.34 }),
    ]);

    expect(spend).toMatchObject({ usd: 0.84, priced: true, hasPrice: true, inputTokens: 2000, cacheReadTokens: 1400 });
    expect(describeBuildSpend(spend)).toBe('This build so far: $0.84 · 70% reused from cache');
  });

  it('shows tokens only when no price is known', () => {
    const spend = spendFromParts([usagePart({ promptTokens: 1000, completionTokens: 234, totalTokens: 1234 })]);

    expect(spend.hasPrice).toBe(false);
    expect(describeBuildSpend(spend)).toBe('This build so far: 1,234 tokens');
  });

  it('says "about" when some calls had no price', () => {
    const spend = spendFromParts([
      usagePart({ promptTokens: 10, completionTokens: 10, totalTokens: 20, usd: 1.2, unpricedTokens: 5 }),
    ]);

    expect(spend.priced).toBe(false);
    expect(describeBuildSpend(spend)).toBe('This build so far: about $1.20');
  });

  it('counts only the replies after the newest message from the person', () => {
    const messages = [
      { role: 'user', parts: [] },
      { role: 'assistant', parts: [usagePart({ promptTokens: 1, completionTokens: 1, totalTokens: 2, usd: 5 })] },
      { role: 'user', parts: [] },
      { role: 'assistant', parts: [usagePart({ promptTokens: 1, completionTokens: 1, totalTokens: 2, usd: 1.5 })] },
    ];

    expect(buildSpendFromMessages(messages).usd).toBe(1.5);
    expect(buildSpendFromMessages(messages.slice(0, 3)).usd).toBe(0);
  });

  it('reads the latest budget pause', () => {
    expect(
      budgetPauseFromParts([{ type: 'data-budget', data: { type: 'budget', spentUsd: 3.1, limitUsd: 3 } }]),
    ).toEqual({ type: 'budget', spentUsd: 3.1, limitUsd: 3 });
    expect(budgetPauseFromParts([{ type: 'data-budget', data: {} }])).toBeNull();

    const amounts = { spent: '620 points', limit: '600 points' };
    expect(
      budgetPauseFromParts([{ type: 'data-budget', data: { type: 'budget', spentUsd: 3.1, limitUsd: 3, amounts } }]),
    ).toMatchObject({ amounts });
  });
});

describe('spending limits', () => {
  const none = { buildUsd: 0, personTodayUsd: 0, workspaceMonthUsd: 0 };

  it('defaults to a $6 pause per build and no hard caps', () => {
    expect(DEFAULT_BUDGETS).toEqual({
      perBuildUsd: 6,
      perPersonDailyUsd: null,
      perPersonMonthlyUsd: null,
      workspaceMonthlyUsd: null,
    });
    expect(checkBudgets(DEFAULT_BUDGETS, { ...none, personTodayUsd: 500, workspaceMonthUsd: 9000 })).toBeNull();
  });

  it('pauses a build at the per-build limit and asks to keep going', () => {
    expect(checkBudgets(DEFAULT_BUDGETS, { ...none, buildUsd: 2.99 })).toBeNull();

    const block = checkBudgets(DEFAULT_BUDGETS, { ...none, buildUsd: 6 });
    expect(block).toMatchObject({ kind: 'build', spentUsd: 6, limitUsd: 6 });
    expect(block?.message).toBe('Keep going? This has used $6.00 so far.');
  });

  it('stops a person at the daily cap and the workspace at the monthly cap, monthly first', () => {
    const budgets = { perBuildUsd: 3, perPersonDailyUsd: 10, perPersonMonthlyUsd: null, workspaceMonthlyUsd: 200 };

    expect(checkBudgets(budgets, { ...none, personTodayUsd: 10 })?.kind).toBe('daily');
    expect(checkBudgets(budgets, { buildUsd: 5, personTodayUsd: 10, workspaceMonthUsd: 200 })?.kind).toBe('monthly');
    expect(checkBudgets(budgets, { ...none, workspaceMonthUsd: 199.99 })).toBeNull();
    expect(checkBudgets(budgets, { ...none, personTodayUsd: 10 })?.message).toMatch(/today’s AI budget of \$10\.00/);
  });

  it('stops a person at their monthly cap, after the workspace cap and before the daily one', () => {
    const budgets = { perBuildUsd: 3, perPersonDailyUsd: 10, perPersonMonthlyUsd: 50, workspaceMonthlyUsd: 200 };

    expect(checkBudgets(budgets, { ...none, personMonthUsd: 50 })?.kind).toBe('person-monthly');
    expect(checkBudgets(budgets, { ...none, personMonthUsd: 50 })?.message).toMatch(
      /budget of \$50\.00 for this month/,
    );
    expect(checkBudgets(budgets, { ...none, personMonthUsd: 50, workspaceMonthUsd: 200 })?.kind).toBe('monthly');
    expect(checkBudgets(budgets, { ...none, personMonthUsd: 50, personTodayUsd: 10 })?.kind).toBe('person-monthly');
    expect(checkBudgets(budgets, { ...none, personMonthUsd: 49.99 })).toBeNull();
  });

  it('words every limit the way the edition shows spending, never in dollars on Devr Cloud', () => {
    const points = (usd: number) => `${usd * 200} points`;

    const limits = {
      ...DEFAULT_BUDGETS,
      perBuildUsd: 3,
      perPersonDailyUsd: 10,
      perPersonMonthlyUsd: 50,
      workspaceMonthlyUsd: 200,
    };

    const spent = [{ buildUsd: 4 }, { personTodayUsd: 10 }, { personMonthUsd: 50 }, { workspaceMonthUsd: 200 }];
    const messages = spent.map((used) => checkBudgets(limits, { ...none, ...used }, points)?.message ?? '');

    expect(messages.map((message) => /\d+ points/.exec(message)?.[0])).toEqual([
      '800 points',
      '2000 points',
      '10000 points',
      '40000 points',
    ]);
    expect(messages.join()).not.toContain('$');
  });

  it('a person’s own limits replace the organization’s defaults, empty ones keep them', () => {
    const org = { perBuildUsd: 3, perPersonDailyUsd: 10, perPersonMonthlyUsd: 100, workspaceMonthlyUsd: 200 };

    expect(limitsForPerson(org, null)).toEqual(org);
    expect(limitsForPerson(org, { dailyUsd: 2, monthlyUsd: null })).toEqual({ ...org, perPersonDailyUsd: 2 });
    expect(limitsForPerson(org, { dailyUsd: null, monthlyUsd: 500 })).toEqual({ ...org, perPersonMonthlyUsd: 500 });
    expect(parsePersonLimits({ dailyUsd: '5', monthlyUsd: '' })).toEqual({
      ok: true,
      limits: { dailyUsd: 5, monthlyUsd: null },
    });
    expect(parsePersonLimits({ dailyUsd: '-1' }).ok).toBe(false);
  });

  it('no limit means no block', () => {
    expect(
      checkBudgets(
        { perBuildUsd: null, perPersonDailyUsd: null, perPersonMonthlyUsd: null, workspaceMonthlyUsd: null },
        { buildUsd: 99, personTodayUsd: 99, workspaceMonthUsd: 99 },
      ),
    ).toBeNull();
  });

  it('reads limits from a form: empty for none, positive amounts only', () => {
    expect(parseBudgets({ perBuildUsd: '5', perPersonDailyUsd: '', workspaceMonthlyUsd: 120.555 })).toEqual({
      ok: true,
      budgets: { perBuildUsd: 5, perPersonDailyUsd: null, perPersonMonthlyUsd: null, workspaceMonthlyUsd: 120.56 },
    });
    expect(parseBudgets({ perBuildUsd: '-1' }).ok).toBe(false);
    expect(parseBudgets({ perBuildUsd: 'lots' }).ok).toBe(false);
    expect(parseBudgets({ perBuildUsd: 0 }).ok).toBe(false);
  });

  it('suggests about $40 per person per month, at least $50', () => {
    expect(recommendedMonthlyUsd(1)).toBe(50);
    expect(recommendedMonthlyUsd(4)).toBe(160);
    expect(recommendedMonthlyUsd(0)).toBe(50);
  });
});

describe('monthly summary', () => {
  const row = (overrides: Partial<UsageGroupRow>): UsageGroupRow => ({
    userId: 'u1',
    userName: 'Mona',
    projectId: 'p1',
    projectName: 'Leave tracker',
    usd: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    unpricedTokens: 0,
    requests: 1,
    ...overrides,
  });

  it('rolls spend up by person and by project, with cache reuse', () => {
    const summary = summarizeUsage([
      row({ usd: 4.5, inputTokens: 1000, outputTokens: 100, cacheReadTokens: 800 }),
      row({ projectId: 'p2', projectName: 'Fleet map', usd: 1.25, inputTokens: 1000, cacheReadTokens: 200 }),
      row({ userId: 'u2', userName: 'Karim', usd: 10, inputTokens: 2000, outputTokens: 50, requests: 3 }),
      row({ userId: 'u2', userName: 'Karim', projectId: null, projectName: null, unpricedTokens: 300, requests: 2 }),
    ]);

    expect(summary.totalUsd).toBe(15.75);
    expect(summary.requests).toBe(7);
    expect(summary.unpricedTokens).toBe(300);
    expect(summary.cacheReusePercent).toBe(25);
    expect(summary.byPerson.map((line) => [line.name, line.usd])).toEqual([
      ['Karim', 10],
      ['Mona', 5.75],
    ]);
    expect(summary.byProject.map((line) => [line.name, line.usd])).toEqual([
      ['Leave tracker', 14.5],
      ['Fleet map', 1.25],
      ['No project', 0],
    ]);
    expect(summary.topProjects.map((line) => line.id)).toEqual(['p1', 'p2']);
    expect(summary.byPerson.find((line) => line.name === 'Mona')?.cacheReusePercent).toBe(50);
  });

  it('keeps only the top projects and names removed people', () => {
    const rows = Array.from({ length: 8 }, (_, index) =>
      row({ projectId: `p${index}`, projectName: `App ${index}`, usd: index, userId: null, userName: null }),
    );

    const summary = summarizeUsage(rows);

    expect(summary.topProjects.map((line) => line.name)).toEqual(['App 7', 'App 6', 'App 5', 'App 4', 'App 3']);
    expect(summary.byPerson[0].name).toBe('Unknown');
  });

  it('is empty for an empty month', () => {
    expect(summarizeUsage([])).toMatchObject({ totalUsd: 0, cacheReusePercent: 0, byPerson: [], topProjects: [] });
  });
});
