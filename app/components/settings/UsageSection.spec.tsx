import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import UsageSection from './UsageSection';
import type { UsageAnalytics } from '~/lib/.server/team/usage-analytics';
import { parseAnalyticsQuery, summarizeAnalytics } from '~/lib/team/usage-analytics';

/* Settings > Usage on a self-hosted server: dollars and tokens. */

const day = new Date().toISOString().slice(0, 10);

const dollars: UsageAnalytics = {
  query: parseAnalyticsQuery(new URLSearchParams()),
  scope: 'organization',
  summary: summarizeAnalytics(
    [
      {
        day,
        userId: 'u1',
        userName: 'Mona',
        provider: 'Anthropic',
        model: 'claude-sonnet-5-5',
        projectId: 'p1',
        projectName: 'Booking app',
        task: 'build',
        ownKey: false,
        usd: 1.5,
        input: 1000,
        output: 500,
        cacheRead: 100,
        cacheWrite: 0,
        unpricedTokens: 0,
        requests: 3,
      },
    ],
    { from: day, to: day },
  ),
  previousUsd: 1,
  options: { people: [{ id: 'u1', name: 'Mona' }], providers: [], models: [] },
  budgets: { perBuildUsd: 3, perPersonDailyUsd: null, perPersonMonthlyUsd: null, workspaceMonthlyUsd: null },
  people: [],
  members: 1,
  recommendedMonthlyUsd: 10,
};

function open() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(dollars)),
  );

  const router = createMemoryRouter([
    {
      id: 'root',
      path: '/',
      loader: () => ({ edition: 'community' }),
      Component: () => <UsageSection account={{ role: 'owner' } as never} />,
    },
  ]);
  render(<RouterProvider router={router} />);
}

describe('Settings > Usage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps dollars and tokens on a self-hosted server', async () => {
    open();
    expect((await screen.findAllByText('$1.50')).length).toBeGreaterThan(0);
    expect(document.body.textContent).toMatch(/Spent on AI/);
    expect(document.body.textContent).toMatch(/token/);
  });
});
