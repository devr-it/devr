import { describe, expect, it, vi } from 'vitest';
import { infraConfig } from './config';
import { fakeGitHub, fakeRailway } from './fakes.test-helper';
import { GitHubClient, tokenAuth } from './github';
import { memoryJobQueue, runNext, type Job, type JobKind } from './jobs';
import { memoryOperationStore } from './operations';
import { createProvisionHandlers, recordJobFailure } from './provision';
import { markerFor, RailwayProvider } from './railway';
import { memoryInfraStore, newInfraRow } from './store';

const quiet = { warn: vi.fn(), error: vi.fn() };

const SNAPSHOT = {
  chatIndex: 'm1',
  files: {
    '/home/project/package.json': { type: 'file', content: '{"name":"todo"}', isBinary: false },
    '/home/project/src/main.ts': { type: 'file', content: 'console.log(1)', isBinary: false },
    '/home/project/.env': { type: 'file', content: 'SECRET=1', isBinary: false },
  },
};

function setup(rows = [newInfraRow('p1', 'todo-app')]) {
  const railwayFake = fakeRailway();
  const githubFake = fakeGitHub();
  const store = memoryInfraStore(rows, { p1: SNAPSHOT });
  const operations = memoryOperationStore();

  let clock = 1_000_000;

  let config = infraConfig({ RAILWAY_API_TOKEN: 'rw', RAILWAY_WORKSPACE_ID: 'ws-1', GITHUB_TOKEN: 'gh' });

  const handlers = createProvisionHandlers({
    store,
    operations,
    now: () => clock,
    providers: async () => ({
      config,
      railway: new RailwayProvider({
        token: 'rw',
        workspaceId: 'ws-1',
        transport: railwayFake.transport,
        logger: quiet,
        sleep: async () => undefined,
      }),
      github: new GitHubClient({ auth: tokenAuth('gh'), transport: githubFake.transport, logger: quiet }),
    }),
  });

  const job = (kind: JobKind, payload: Record<string, unknown> = {}): Job => ({
    id: 'j',
    kind,
    projectId: 'p1',
    payload,
    attempts: 1,
    maxAttempts: 8,
    createdBy: null,
  });
  const run = (kind: JobKind, payload: Record<string, unknown> = {}) =>
    handlers[kind]!(job(kind, payload), { heartbeat: async () => undefined });

  return {
    railwayFake,
    githubFake,
    store,
    operations,
    handlers,
    run,
    advance: (ms: number) => (clock += ms),
    row: () => store.rows.get('p1')!,
    setConfig: (change: Partial<typeof config>) => (config = { ...config, ...change }),
  };
}

describe('provision', () => {
  it('creates the repo, hosting, database and app, then waits for the deployment', async () => {
    const t = setup();

    await t.run('provision');

    const row = t.row();
    expect(row).toMatchObject({
      status: 'provisioning',
      stage: 'deploying',
      repoOwner: 'devr-it',
      repoName: 'todo-app',
      repoUrl: 'https://github.com/devr-it/todo-app',
      deployStatus: 'DEPLOYING',
    });
    expect(row.liveUrl).toMatch(/^https:\/\/app-\d+\.up\.railway\.app$/);
    expect(row.devUrl).toMatch(/^https:\/\/app-\d+\.up\.railway\.app$/);
    expect(row.liveUrl).not.toBe(row.devUrl);

    // Repo: main has the files (no .env), dev exists, and the description carries the marker.
    const repo = t.githubFake.state.repos.get('devr-it/todo-app')!;
    expect(repo.description).toContain(markerFor('p1'));
    expect(t.githubFake.filesAt('devr-it/todo-app', 'main').map((file) => file.path)).toEqual([
      'package.json',
      'src/main.ts',
    ]);
    expect(t.githubFake.state.refs.get('devr-it/todo-app:dev')).toBe(row.devSha);

    // Hosting: one marked project, production + dev, Postgres + app, a disk and password per environment.
    const state = t.railwayFake.state;
    expect(state.projects).toEqual([
      expect.objectContaining({ name: 'devr-todo-app', description: 'devr-project:p1' }),
    ]);
    expect(state.environments.map((env) => env.name).sort()).toEqual(['dev', 'production']);
    expect(state.services.map((service) => service.name)).toEqual(['Postgres', 'app']);
    expect(state.services[1].source).toEqual({ repo: 'devr-it/todo-app' });
    expect(state.volumes).toHaveLength(2);
    expect(state.triggers.map((trigger) => trigger.branch).sort()).toEqual(['dev', 'main']);

    const appVars = state.variables.get(`${row.railwayDevEnvId}:${row.railwayAppServiceId}`)!;
    expect(appVars).toMatchObject({ DATABASE_URL: '${{Postgres.DATABASE_URL}}', PORT: '8080', DEVR_ENV: 'dev' });

    const prodDb = state.variables.get(`${row.railwayProdEnvId}:${row.railwayDbServiceId}`)!;
    const devDb = state.variables.get(`${row.railwayDevEnvId}:${row.railwayDbServiceId}`)!;
    expect(prodDb.POSTGRES_PASSWORD).toMatch(/^[A-Za-z0-9]{20,}$/);
    expect(prodDb.POSTGRES_PASSWORD).not.toBe(devDb.POSTGRES_PASSWORD);

    expect(t.store.enqueued).toEqual([expect.objectContaining({ kind: 'watch-deploy', dedupeKey: 'watch:p1' })]);

    // The deployment finished: the app is live.
    await t.run('watch-deploy', { startedAt: 1_000_000 });
    expect(t.row()).toMatchObject({ status: 'live', stage: 'live', deployStatus: 'SUCCESS', lastError: null });
  });

  it('running provision again creates nothing new', async () => {
    const t = setup();
    await t.run('provision');

    const before = {
      projects: t.railwayFake.state.projects.length,
      services: t.railwayFake.state.services.length,
      volumes: t.railwayFake.state.volumes.length,
      repos: t.githubFake.state.repos.size,
    };

    await t.store.update('p1', { status: 'provisioning' });
    await t.run('provision');

    expect({
      projects: t.railwayFake.state.projects.length,
      services: t.railwayFake.state.services.length,
      volumes: t.railwayFake.state.volumes.length,
      repos: t.githubFake.state.repos.size,
    }).toEqual(before);
  });

  it('recovers when a creating call timed out after it took effect (no duplicates)', async () => {
    const t = setup();
    t.railwayFake.failNext('serviceCreate', 'timeout');

    await expect(t.run('provision')).rejects.toMatchObject({ retryable: true });
    expect(t.railwayFake.state.services).toHaveLength(1);

    // The retry finds the database it created and carries on.
    await t.run('provision');
    expect(t.railwayFake.state.services.map((service) => service.name)).toEqual(['Postgres', 'app']);
    expect(t.railwayFake.state.projects).toHaveLength(1);
  });

  it('recovers the database password step without ever replacing a set password', async () => {
    const t = setup();
    t.railwayFake.failNext('variableCollectionUpsert', 'timeout');

    // The upsert is retry-safe, so the client already retried it: provisioning completes.
    await t.run('provision');

    const row = t.row();

    const first = t.railwayFake.state.variables.get(
      `${row.railwayProdEnvId}:${row.railwayDbServiceId}`,
    )!.POSTGRES_PASSWORD;

    await t.store.update('p1', { status: 'provisioning' });
    await t.run('provision');
    expect(
      t.railwayFake.state.variables.get(`${row.railwayProdEnvId}:${row.railwayDbServiceId}`)!.POSTGRES_PASSWORD,
    ).toBe(first);
  });

  it('needs a person when an interrupted step cannot be proven either way', async () => {
    const t = setup();
    await t.run('provision');
    await t.store.update('p1', { status: 'provisioning' });

    // The hosting project step was interrupted, and nothing carries our marker.
    t.operations.records.set('p1\u0000railway-project', { status: 'intent', result: null });
    t.railwayFake.state.projects[0].description = 'renamed by someone';

    await expect(t.run('provision')).rejects.toMatchObject({ code: 'reconciliation_required' });
  });

  it('an interrupted repo step whose repo provably does not exist is created once', async () => {
    const t = setup();
    await t.operations.insertIntent('p1', 'repo');

    await t.run('provision');
    expect(t.githubFake.state.repos.size).toBe(1);
  });

  it('an interrupted repo step never adopts a repo that is not ours', async () => {
    const t = setup([newInfraRow('p1', 'todo-app', { repoOwner: 'devr-it', repoName: 'todo-app' })]);
    t.githubFake.createRepo('devr-it', 'todo-app', 'Someone else’s project');
    await t.operations.insertIntent('p1', 'repo');

    await expect(t.run('provision')).rejects.toMatchObject({ code: 'reconciliation_required' });
  });

  it('moves the repo when the admin changes where code goes before the app is live', async () => {
    const t = setup();

    // First attempt: the repo is made in devr-it, then Railway refuses the app service.
    t.railwayFake.failNext('serviceCreate:repo', 'refused');
    await expect(t.run('provision')).rejects.toMatchObject({ code: 'configuration' });
    expect(t.row().repoOwner).toBe('devr-it');
    expect(t.githubFake.state.repos.has('devr-it/todo-app')).toBe(true);

    // The admin picks their own account, then presses Try again.
    t.setConfig({ githubOrg: 'octo', githubOwnerKind: 'user' });
    await t.store.update('p1', { status: 'provisioning' });
    await t.run('provision');

    expect(t.row().repoOwner).toBe('octo');
    expect(t.githubFake.state.repos.has('octo/todo-app')).toBe(true);
    expect(t.githubFake.state.repos.has('devr-it/todo-app')).toBe(false);
    expect(t.railwayFake.state.services.find((service) => service.name === 'app')?.source).toEqual({
      repo: 'octo/todo-app',
    });
  });

  it('picks another repo name when the org already has an unrelated repo with that name', async () => {
    const t = setup();
    t.githubFake.createRepo('devr-it', 'todo-app', 'Someone else’s project');

    await t.run('provision');
    expect(t.row().repoName).toBe('todo-app-2');
  });

  it('refuses to adopt a hosting project that is not ours', async () => {
    const t = setup();

    // A crash left the project step unfinished, and the only match has a different marker.
    await t.run('provision');
    t.railwayFake.state.projects[0].description = 'devr-project:intruder';
    await t.store.update('p1', { status: 'provisioning' });

    await expect(t.run('provision')).rejects.toMatchObject({ code: 'ownership' });
  });

  it('marks setup failures as needing attention, in plain words', async () => {
    const t = setup();

    const job: Job = {
      id: 'j',
      kind: 'provision',
      projectId: 'p1',
      payload: {},
      attempts: 8,
      maxAttempts: 8,
      createdBy: null,
    };

    await recordJobFailure(t.store, job, 'GitHub did not accept the saved token. An admin can update it.');
    expect(t.row()).toMatchObject({ status: 'needs_attention', lastError: expect.stringContaining('GitHub') });
  });
});

describe('after going live', () => {
  async function live() {
    const t = setup();
    await t.run('provision');
    await t.run('watch-deploy', { startedAt: 1_000_000 });

    return t;
  }

  /** The latest production deployment of the app service. */
  function production(t: Awaited<ReturnType<typeof live>>) {
    const row = t.row();
    return t.railwayFake.state.deployments.find(
      (d) => d.environmentId === row.railwayProdEnvId && d.serviceId === row.railwayAppServiceId,
    )!;
  }

  it('commits each build turn to dev and publishes dev to main', async () => {
    const t = await live();
    t.store.snapshots.p1 = {
      files: {
        ...SNAPSHOT.files,
        '/home/project/src/main.ts': { type: 'file', content: 'console.log(2)', isBinary: false },
      },
    };

    await t.run('sync-dev', { messageId: 'm2' });

    const dev = t.githubFake.filesAt('devr-it/todo-app', 'dev');
    expect(dev.find((file) => file.path === 'src/main.ts')?.content).toBe('console.log(2)');

    const devHead = t.githubFake.state.refs.get('devr-it/todo-app:dev')!;
    expect(t.githubFake.state.commits.get(devHead)?.message).toBe('Add a dark mode switch');

    // Main is untouched until Publish.
    expect(t.githubFake.filesAt('devr-it/todo-app', 'main').find((f) => f.path === 'src/main.ts')?.content).toBe(
      'console.log(1)',
    );

    t.store.enqueued.length = 0;
    await t.run('publish', { note: 'Ship the dark mode' });
    expect(t.githubFake.filesAt('devr-it/todo-app', 'main').find((f) => f.path === 'src/main.ts')?.content).toBe(
      'console.log(2)',
    );
    expect(t.row().liveSha).toBe(t.githubFake.state.refs.get('devr-it/todo-app:main'));
    expect(t.store.enqueued).toEqual([expect.objectContaining({ kind: 'watch-deploy' })]);
  });

  it('stops a publish whose database update would lose data, unless that migration was confirmed', async () => {
    const t = await live();

    const withMigrations = (extra: Record<string, unknown>) => ({
      files: {
        ...SNAPSHOT.files,
        '/home/project/drizzle/0000_init.sql': {
          type: 'file',
          content: 'CREATE TABLE "notes" ("id" uuid PRIMARY KEY NOT NULL, "title" text NOT NULL);',
          isBinary: false,
        },
        ...extra,
      },
    });

    // The first version's migrations are recorded at setup: they ran on an empty database.
    expect(t.row().appliedMigrations).toEqual([]);
    t.store.rows.set('p1', { ...t.row(), appliedMigrations: ['0000_init'] });

    t.store.snapshots.p1 = withMigrations({
      '/home/project/drizzle/0001_tidy.sql': { type: 'file', content: 'DROP TABLE "notes";', isBinary: false },
    });

    const head = t.githubFake.state.refs.get('devr-it/todo-app:main');

    await expect(t.run('publish')).rejects.toMatchObject({
      code: 'invalid',
      retryable: false,
      message: expect.stringContaining('delete the “notes” table'),
    });
    expect(t.githubFake.state.refs.get('devr-it/todo-app:main')).toBe(head);
    expect(t.row().appliedMigrations).toEqual(['0000_init']);

    await t.run('publish', { acknowledged: ['0001_tidy'] });
    expect(t.githubFake.state.refs.get('devr-it/todo-app:main')).not.toBe(head);
    expect(t.row().appliedMigrations).toEqual(['0000_init', '0001_tidy']);
  });

  it('publishes safe database updates without asking', async () => {
    const t = await live();
    t.store.rows.set('p1', { ...t.row(), appliedMigrations: [] });
    t.store.snapshots.p1 = {
      files: {
        ...SNAPSHOT.files,
        '/home/project/drizzle/0000_init.sql': {
          type: 'file',
          content: 'CREATE TABLE "notes" ("id" uuid PRIMARY KEY NOT NULL);',
          isBinary: false,
        },
      },
    };

    await t.run('publish');
    expect(t.row().appliedMigrations).toEqual(['0000_init']);
  });

  it('publishing with no changes does nothing', async () => {
    const t = await live();
    t.store.enqueued.length = 0;

    const head = t.githubFake.state.refs.get('devr-it/todo-app:main');

    await t.run('publish');
    expect(t.githubFake.state.refs.get('devr-it/todo-app:main')).toBe(head);
    expect(t.store.enqueued).toEqual([]);
  });

  it('a failed deployment is reported in product language, not as a broken setup', async () => {
    const t = await live();
    production(t).status = 'CRASHED';

    await t.run('watch-deploy', { startedAt: 1_000_000 });
    expect(t.row()).toMatchObject({ status: 'live', deployStatus: 'CRASHED' });
    expect(t.row().lastError).toMatch(/didn’t start/);
  });

  it('keeps waiting while a deployment is in progress, then gives up politely', async () => {
    const t = await live();
    production(t).status = 'BUILDING';

    expect(await t.run('watch-deploy', { startedAt: 1_000_000 })).toEqual({ rescheduleMs: 15_000 });

    t.advance(31 * 60_000);
    expect(await t.run('watch-deploy', { startedAt: 1_000_000 })).toBeUndefined();
    expect(t.row().lastError).toMatch(/longer than usual/);
  });

  it('redeploys and rolls back to an earlier version by opaque reference', async () => {
    const t = await live();
    const row = t.row();

    const scopeDeployments = () =>
      t.railwayFake.state.deployments.filter(
        (d) => d.environmentId === row.railwayProdEnvId && d.serviceId === row.railwayAppServiceId,
      );

    await t.run('redeploy', { environment: 'production' });
    expect(scopeDeployments()).toHaveLength(2);

    const { opaqueRef } = await import('./http');
    const target = scopeDeployments()[1];
    target.commitHash = t.row().liveSha!;
    await t.run('publish'); // nothing to publish; main stays at the first version

    const deploymentRollback = () =>
      t.railwayFake.state.calls.filter((call) => call.operation === 'deploymentRollback');

    await expect(t.run('rollback', { ref: 'ffffffffffffffff' })).rejects.toMatchObject({ code: 'invalid' });
    expect(deploymentRollback()).toHaveLength(0);

    await t.run('rollback', { ref: await opaqueRef('p1', target.id) });
    expect(deploymentRollback()).toEqual([expect.objectContaining({ variables: { id: target.id } })]);

    // Rolling back to a version whose commit GitHub no longer has still restores the deployment.
    target.commitHash = 'b'.repeat(40);
    await t.run('rollback', { ref: await opaqueRef('p1', target.id) });
    expect(deploymentRollback()).toHaveLength(2);
  });

  it('adds a custom domain and keeps its DNS records', async () => {
    const t = await live();

    await t.run('add-domain', { domain: 'todo.example.com' });
    await t.run('add-domain', { domain: 'todo.example.com' });

    expect(t.railwayFake.state.customDomains).toHaveLength(1);
    expect(t.row().customDomains).toEqual([
      expect.objectContaining({ domain: 'todo.example.com', records: [expect.objectContaining({ type: 'CNAME' })] }),
    ]);
  });

  it('archives first, then removes the hosting project after the grace period and archives the repo', async () => {
    const t = await live();
    const deleteAfter = new Date(1_000_000 + 7 * 86_400_000).toISOString();
    await t.store.update('p1', { status: 'archived', archivedAt: new Date(1_000_000).toISOString(), deleteAfter });

    await t.run('archive');
    expect(t.railwayFake.state.deployments.filter((d) => d.status === 'REMOVED').length).toBeGreaterThan(0);
    expect(t.railwayFake.state.projects).toHaveLength(1);
    expect(t.store.enqueued.at(-1)).toMatchObject({ kind: 'delete-project', delayMs: 7 * 86_400_000 });

    // Too early: wait.
    expect(await t.run('delete-project')).toEqual({ rescheduleMs: 7 * 86_400_000 });
    expect(t.railwayFake.state.projects).toHaveLength(1);

    t.advance(7 * 86_400_000);
    await t.run('delete-project');
    expect(t.railwayFake.state.projects).toHaveLength(0);
    expect(t.githubFake.state.repos.get('devr-it/todo-app')?.archived).toBe(true);
    expect(t.row()).toMatchObject({ status: 'deleted', railwayProjectId: null, liveUrl: null });
    expect(t.operations.records.size).toBe(0);
  });

  it('pauses an app by stopping its servers only, keeps it stopped, and starts it again', async () => {
    const t = await live();
    const statuses = () => t.railwayFake.state.deployments.map((deployment) => deployment.status);

    // Started again before the job ran: nothing to stop.
    await t.run('pause');
    expect(statuses()).not.toContain('REMOVED');

    await t.store.update('p1', { pausedAt: new Date(1_000_000).toISOString() });
    await t.run('pause');

    const stopped = statuses();
    expect(stopped).toContain('REMOVED');
    expect(t.row()).toMatchObject({ status: 'live', deployStatus: 'REMOVED' });
    expect(t.railwayFake.state.projects).toHaveLength(1);
    expect(t.store.enqueued.at(-1)?.kind).not.toBe('delete-project');

    // Work that was already waiting must not start it.
    for (const kind of ['redeploy', 'publish', 'sync-dev'] as const) {
      await t.run(kind);
    }

    expect(statuses()).toEqual(stopped);

    await t.store.update('p1', { pausedAt: null });
    await t.run('redeploy', { environment: 'production' });
    expect(statuses().length).toBeGreaterThan(stopped.length);
    expect(t.row().deployStatus).toBe('DEPLOYING');
  });

  it('never deletes a hosting project whose marker changed', async () => {
    const t = await live();
    await t.store.update('p1', { status: 'archived', deleteAfter: new Date(0).toISOString() });
    t.railwayFake.state.projects[0].description = 'devr-project:someone-else';

    await expect(t.run('delete-project')).rejects.toMatchObject({ code: 'ownership' });
    expect(t.railwayFake.state.projects).toHaveLength(1);
    expect(t.railwayFake.state.calls.map((call) => call.operation)).not.toContain('projectDelete');
  });

  it('a restored app is not deleted', async () => {
    const t = await live();
    await t.run('delete-project');
    expect(t.railwayFake.state.projects).toHaveLength(1);
    expect(t.row().status).toBe('live');
  });
});

describe('job runner with provisioning', () => {
  it('retries a provider outage with backoff and finishes the setup', async () => {
    const t = setup();
    const queue = memoryJobQueue({ now: () => 0 });
    const job = queue.add('provision', 'p1');
    t.githubFake.failNext('POST', '/orgs/devr-it/repos');

    await runNext(queue, t.handlers, { workerId: 'w', logger: quiet, random: () => 1 });
    expect(job.status).toBe('queued');
    expect(job.lastError).toMatch(/GitHub is busy/);

    job.runAfter = 0;
    await runNext(queue, t.handlers, { workerId: 'w', logger: quiet });
    expect(job.status).toBe('done');
    expect(t.githubFake.state.repos.size).toBe(1);
  });
});
