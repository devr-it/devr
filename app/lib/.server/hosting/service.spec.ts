import { describe, expect, it, vi } from 'vitest';
import {
  adviceFor,
  connectionStatuses,
  decideStack,
  dispatchPublish,
  hostingSettingsView,
  notReady,
  readyProviders,
  saveHostingSettings,
  testHostingConnection,
} from './service';
import { memoryHostingStore } from '~/lib/.server/infra/hosting-store';
import type { TeamUser } from '~/lib/.server/team/auth';
import type { Sql } from '~/lib/.server/team/sql';
import { DEFAULT_STACK, publishPlan, railwayDatabaseKind, type Stack } from '~/lib/team/hosting';
import { STATIC_NEEDS } from '~/lib/team/stack-advice';
import { action, loader } from '~/routes/api.hosting';

const admin: TeamUser = { id: 'u-admin', email: 'admin@example.com', name: 'Ada', role: 'admin' };
const member: TeamUser = { id: 'u-member', email: 'm@example.com', name: 'Max', role: 'member' };

// Audit writes go through this; audit() swallows its own errors, so a stub that throws is enough.
const sql = (() => {
  throw new Error('no database in tests');
}) as unknown as Sql;

const railwayStack: Stack = { code: 'github', compute: 'railway', database: 'railway-postgres', files: 'devr' };
const github = { ownerKind: 'org', owner: 'acme', layout: 'repo-per-app', repoPattern: '{app}', branch: 'main' };
const connectedEnv = { RAILWAY_API_TOKEN: 'rw', RAILWAY_WORKSPACE_ID: 'ws', GITHUB_TOKEN: 'gh' };

vi.spyOn(console, 'error').mockImplementation(() => undefined);

describe('what can be used', () => {
  it('Devr needs nothing; GitHub and Railway need their connections', () => {
    const ready = readyProviders(connectionStatuses({}), false);
    expect(ready).toEqual({ code: ['none'], compute: ['devr'], database: ['devr'], files: ['devr'] });
    expect(notReady(railwayStack, ready)).toHaveLength(3);
  });

  it('GitHub code also needs where the code goes', () => {
    expect(readyProviders(connectionStatuses({ GITHUB_TOKEN: 'gh' }), false).code).toEqual(['none']);
    expect(readyProviders(connectionStatuses({ GITHUB_TOKEN: 'gh' }), true).code).toEqual(['none', 'github']);
  });

  it('everything is ready once Railway and GitHub are connected', () => {
    const ready = readyProviders(connectionStatuses(connectedEnv), true);
    expect(notReady(railwayStack, ready)).toEqual([]);
    expect(ready.compute).toEqual(['devr', 'railway']);
  });

  it('placeholder values from .env.example do not count as connected', () => {
    const status = connectionStatuses({ GITHUB_TOKEN: 'your_github_token_here' }).find((item) => item.id === 'github');
    expect(status).toMatchObject({ connected: false, missing: ['GitHub token'] });
  });
});

describe('publishing routes by slot', () => {
  const handlers = () => ({ railway: vi.fn(async () => undefined), github: vi.fn(async () => undefined) });

  it('Devr host: nothing on the server (the browser uploads to the app host as before)', async () => {
    const spies = handlers();
    expect(await dispatchPublish(publishPlan(DEFAULT_STACK), spies)).toEqual([]);
    expect(spies.railway).not.toHaveBeenCalled();
    expect(spies.github).not.toHaveBeenCalled();
  });

  it('code on GitHub: queues the code export', async () => {
    const spies = handlers();
    expect(await dispatchPublish(publishPlan({ ...DEFAULT_STACK, code: 'github' }), spies)).toEqual(['github']);
  });

  it('Railway: the existing Railway flow only', async () => {
    const spies = handlers();
    expect(await dispatchPublish(publishPlan(railwayStack), spies)).toEqual(['railway']);
    expect(spies.github).not.toHaveBeenCalled();
  });
});

describe('workspace settings', () => {
  it('members can’t change where apps go', async () => {
    const store = memoryHostingStore();
    await expect(saveHostingSettings(sql, store, {}, member, { stack: railwayStack })).rejects.toMatchObject({
      status: 403,
    });
    await expect(testHostingConnection({}, member, 'github', {})).rejects.toMatchObject({ status: 403 });
    expect(store.workspace.stack).toBeNull();
  });

  it('defaults to Simple, and to Railway for workspaces that already had it', async () => {
    expect((await hostingSettingsView(memoryHostingStore(), {})).stack).toEqual(DEFAULT_STACK);
    expect(await hostingSettingsView(memoryHostingStore(), connectedEnv)).toMatchObject({
      stack: railwayStack,
      source: 'legacy',
    });
  });

  it('won’t save a stack whose connections are missing', async () => {
    const result = await saveHostingSettings(sql, memoryHostingStore(), {}, admin, { stack: railwayStack });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('isn’t set up yet') });
  });

  it('won’t save a combination that doesn’t work, or a coming-soon choice', async () => {
    const store = memoryHostingStore({ stack: null, github });

    const mixed = await saveHostingSettings(sql, store, connectedEnv, admin, {
      stack: { ...DEFAULT_STACK, database: 'railway-postgres' },
    });
    expect(mixed).toMatchObject({ ok: false, message: expect.stringContaining('built-in database') });

    const soon = await saveHostingSettings(sql, store, connectedEnv, admin, {
      stack: { ...DEFAULT_STACK, compute: 'fly' },
    });
    expect(soon).toMatchObject({ ok: false, message: expect.stringContaining('coming soon') });
  });

  it('saves GitHub settings and a ready stack; shows field errors in plain words', async () => {
    const store = memoryHostingStore();
    const bad = await saveHostingSettings(sql, store, connectedEnv, admin, { github: { ...github, owner: '' } });
    expect(bad).toMatchObject({ ok: false, errors: { owner: expect.any(String) } });

    const good = await saveHostingSettings(sql, store, connectedEnv, admin, { github, stack: railwayStack });
    expect(good.ok).toBe(true);
    expect(store.workspace.stack).toEqual(railwayStack);
    expect(good.ok && good.view).toMatchObject({ stack: railwayStack, source: 'workspace' });
  });

  it('starts on Pick for me (Auto); saves Ask mode; a saved stack means a fixed default', async () => {
    const store = memoryHostingStore();
    expect((await hostingSettingsView(store, {})).choice).toEqual({ strategy: 'pick', mode: 'auto' });

    const ask = await saveHostingSettings(sql, store, {}, admin, { choice: { mode: 'ask' } });
    expect(ask.ok && ask.view.choice).toEqual({ strategy: 'pick', mode: 'ask' });

    const fixed = await saveHostingSettings(sql, store, {}, admin, { stack: DEFAULT_STACK });
    expect(fixed.ok && fixed.view.choice).toEqual({ strategy: 'fixed', mode: 'ask' });

    const back = await saveHostingSettings(sql, store, {}, admin, { choice: { strategy: 'pick' } });
    expect(back.ok && back.view.choice).toEqual({ strategy: 'pick', mode: 'ask' });
  });

  it('switching to a fixed default stores the stack it shows', async () => {
    const store = memoryHostingStore();
    const result = await saveHostingSettings(sql, store, {}, admin, { choice: { strategy: 'fixed' } });
    expect(result.ok).toBe(true);
    expect(store.workspace.stack).toEqual(DEFAULT_STACK);
  });

  it('the server setting keeps a fixed default: Pick for me can’t be turned on', async () => {
    const result = await saveHostingSettings(sql, memoryHostingStore(), { DEVR_STACK_PRESET: 'simple' }, admin, {
      choice: { strategy: 'pick' },
    });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('DEVR_STACK_PRESET') });
  });

  it('the server setting locks the default', async () => {
    const result = await saveHostingSettings(sql, memoryHostingStore(), { DEVR_STACK_PRESET: 'simple' }, admin, {
      stack: DEFAULT_STACK,
    });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('DEVR_STACK_PRESET') });
  });

  it('tests with a typed token first, without ever returning it', async () => {
    const transport = vi.fn(
      async () =>
        new Response(JSON.stringify({ login: 'ada' }), { status: 200, headers: { 'x-oauth-scopes': 'repo' } }),
    );
    const result = await testHostingConnection(
      { GITHUB_TOKEN: 'saved' },
      admin,
      'github',
      { secrets: { GITHUB_TOKEN: ' typed ' } },
      transport,
    );

    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain('typed');
    expect(
      new Headers((transport.mock.calls[0] as unknown as [string, RequestInit])[1].headers).get('Authorization'),
    ).toBe('Bearer typed');
  });
});

describe('/api/hosting', () => {
  const context = (user: TeamUser | undefined) =>
    ({ cloudflare: { env: { DATABASE_URL: 'postgres://test' } }, teamUser: user }) as never;

  it('is for admins only', async () => {
    const read = (await loader({
      request: new Request('http://x/api/hosting'),
      context: context(member),
      params: {},
    } as never)) as Response;
    expect(read.status).toBe(403);

    const write = (await action({
      request: new Request('http://x/api/hosting', {
        method: 'POST',
        body: JSON.stringify({ op: 'save', stack: DEFAULT_STACK }),
      }),
      context: context(member),
      params: {},
    } as never)) as Response;
    expect(write.status).toBe(403);

    const anonymous = (await loader({
      request: new Request('http://x/api/hosting'),
      context: context(undefined),
      params: {},
    } as never)) as Response;
    expect(anonymous.status).toBe(401);
  });

  it('limits Test connection to 10 a minute per admin', async () => {
    const user: TeamUser = { ...admin, id: 'u-rate' };
    const statuses: number[] = [];

    for (let index = 0; index < 11; index++) {
      const response = (await action({
        request: new Request('http://x/api/hosting', {
          method: 'POST',
          headers: { 'x-forwarded-for': `10.0.0.${index}` },
          body: JSON.stringify({ op: 'test', connection: 'vercel' }),
        }),
        context: context(user),
        params: {},
      } as never)) as Response;
      statuses.push(response.status);
    }

    expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe('Pick for me, per app', () => {
  const serverApp = {
    ...STATIC_NEEDS,
    server: 'node' as const,
    database: 'relational' as const,
    engine: 'postgres' as const,
  };

  it('uses the workspace’s connections: Railway once it is connected, else says what to connect', () => {
    expect(adviceFor(serverApp, connectedEnv, true)).toMatchObject({
      ready: true,
      stack: railwayStack,
      headline: 'Railway (app + database)',
    });
    expect(adviceFor(serverApp, {}, false)).toMatchObject({ ready: false, needsSetup: ['railway', 'github'] });
    expect(adviceFor(STATIC_NEEDS, {}, false)).toMatchObject({ ready: true, stack: DEFAULT_STACK });
  });

  it('publishes picked apps to the pick; an app live on Railway stays there; own choices win', () => {
    const advice = adviceFor(STATIC_NEEDS, connectedEnv, true);

    expect(decideStack({ choice: 'pick', advice, resolved: railwayStack, hasOwnHosting: false }).compute).toBe('devr');
    expect(decideStack({ choice: 'pick', advice, resolved: railwayStack, hasOwnHosting: true })).toEqual(railwayStack);
    expect(decideStack({ choice: 'manual', advice, resolved: railwayStack, hasOwnHosting: false })).toEqual(
      railwayStack,
    );
  });

  it('creates the database the stack names on Railway', () => {
    expect(railwayDatabaseKind(railwayStack)).toBe('postgres');
    expect(railwayDatabaseKind({ database: 'railway-mysql' })).toBe('mysql');
    expect(railwayDatabaseKind({ database: 'railway-mongo' })).toBe('mongo');
  });
});
