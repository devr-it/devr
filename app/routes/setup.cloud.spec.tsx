import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * First-run setup's AI step in both editions. Community: choose "each person
 * connects their own" or paste a shared key, unchanged. Devr Cloud: the step
 * says AI is included and asks for no key, and the per-person choice cannot
 * be set (the platform's keys are always used).
 */

const { setAiKeysPolicy, setupStatus } = vi.hoisted(() => ({
  setAiKeysPolicy: vi.fn(),
  setupStatus: vi.fn(),
}));

vi.mock('~/lib/.server/team/workspace-keys', () => ({
  getSetupStatus: setupStatus,
  listWorkspaceKeys: vi.fn(async () => []),
  invalidateWorkspaceCache: vi.fn(),
}));
vi.mock('~/lib/.server/team/member-keys', () => ({ setAiKeysPolicy }));
vi.mock('~/lib/.server/team/sql', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  withSql: (_env: unknown, fn: (sql: unknown) => unknown) => fn({}),
}));
vi.mock('~/components/hosting/WhereAppsGo', () => ({ WhereAppsGo: () => null }));

const { default: SetupRoute, loader, action } = await import('./setup');

const admin = { id: 'u1', name: 'Ada Admin', email: 'ada@example.com', role: 'owner' };
const communityEnv = { DATABASE_URL: 'postgres://test', TEAM_SECRET_KEY: 'x'.repeat(40) };
const cloudEnv = { ...communityEnv, DEVR_EDITION: 'cloud' };

const contextFor = (env: Record<string, unknown>) => ({ cloudflare: { env }, teamUser: admin });

async function renderAiStep(env: Record<string, unknown>) {
  const router = createMemoryRouter(
    [
      {
        path: '/setup',
        Component: SetupRoute,
        loader: ({ request }) => loader({ request, context: contextFor(env) } as unknown as LoaderFunctionArgs),
      },
    ],
    { initialEntries: ['/setup?step=ai'] },
  );

  render(<RouterProvider router={router} />);

  return screen.findByRole('heading', { level: 1 });
}

function choosePerPerson(env: Record<string, unknown>) {
  const body = new FormData();
  body.set('intent', 'ai-per-person');

  return action({
    request: new Request('http://localhost/setup', { method: 'POST', body }),
    context: contextFor(env),
  } as unknown as ActionFunctionArgs);
}

beforeEach(() => {
  vi.clearAllMocks();
  setupStatus.mockResolvedValue({ hasAdmin: true, hasAiKey: false, aiPerPerson: false });
});

describe('setup AI step in Community', () => {
  it('offers personal AI or a shared key', async () => {
    expect((await renderAiStep(communityEnv)).textContent).toBe('Connect an AI model');
    expect(screen.getByRole('button', { name: 'Each person connects their own' })).toBeTruthy();
    expect(screen.queryByText(/AI is included/)).toBeNull();
  });

  it('saves the per-person choice', async () => {
    await choosePerPerson(communityEnv);
    expect(setAiKeysPolicy).toHaveBeenCalledWith(expect.anything(), admin, 'byok', expect.anything());
  });
});

describe('setup AI step in Devr Cloud', () => {
  it('says AI is included and asks for no key', async () => {
    expect((await renderAiStep(cloudEnv)).textContent).toBe('AI is included');
    expect(screen.queryByRole('button', { name: 'Each person connects their own' })).toBeNull();
    expect(screen.queryByText(/share one key/i)).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('link', { name: 'Continue' }).getAttribute('href')).toBe('/setup?step=hosting');
  });

  it('never sets the per-person key policy', async () => {
    const response = await choosePerPerson(cloudEnv);

    expect((response as Response).status).toBe(302);
    expect(setAiKeysPolicy).not.toHaveBeenCalled();
  });
});
