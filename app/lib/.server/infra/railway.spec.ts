import { describe, expect, it, vi } from 'vitest';
import { InfraError } from './errors';
import { fakeRailway } from './fakes.test-helper';
import { markerFor, RailwayProvider } from './railway';

function provider(fake = fakeRailway(), logger = { warn: vi.fn(), error: vi.fn() }) {
  return {
    fake,
    logger,
    railway: new RailwayProvider({
      token: 'rw-secret-token',
      workspaceId: 'ws-1',
      transport: fake.transport,
      logger,
      sleep: async () => undefined,
    }),
  };
}

describe('RailwayProvider', () => {
  it('creates a private project in the workspace with the ownership marker', async () => {
    const { railway, fake } = provider();
    const id = await railway.createProject('devr-todo', markerFor('p1'));

    expect(fake.state.projects).toEqual([
      { id, name: 'devr-todo', description: 'devr-project:p1', workspaceId: 'ws-1' },
    ]);
    expect(fake.state.calls[0].variables).toMatchObject({
      input: { isPublic: false, workspaceId: 'ws-1', defaultEnvironmentName: 'production' },
    });
    expect(await railway.findProject(markerFor('p1'))).toBe(id);
    expect(await railway.findProject(markerFor('p2'))).toBeNull();
  });

  it('sends the token only in the Authorization header', async () => {
    const seen: RequestInit[] = [];
    const fake = fakeRailway();

    const railway = new RailwayProvider({
      token: 'rw-secret-token',
      workspaceId: 'ws-1',
      transport: async (url, init) => {
        seen.push(init!);
        return fake.transport(url, init);
      },
    });

    await railway.createProject('devr-a', markerFor('p1'));

    expect(new Headers(seen[0].headers).get('Authorization')).toBe('Bearer rw-secret-token');
    expect(String(seen[0].body)).not.toContain('rw-secret-token');

    // Cloudflare Workers reject redirect: 'error'; redirects come back as 3xx and are refused.
    expect(seen[0].redirect).toBe('manual');
    expect(seen[0].signal).toBeInstanceOf(AbortSignal);
  });

  it('refuses a redirect instead of following it with the token', async () => {
    const railway = new RailwayProvider({
      token: 'rw-secret-token',
      workspaceId: 'ws-1',
      transport: async () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example/' } }),
    });

    await expect(railway.createProject('devr-a', markerFor('p1'))).rejects.toMatchObject({ code: 'provider' });
  });

  it('refuses to delete a project whose marker does not match', async () => {
    const { railway, fake } = provider();
    const id = await railway.createProject('devr-a', markerFor('someone-else'));

    await expect(railway.deleteProject(id, markerFor('p1'))).rejects.toMatchObject({ code: 'ownership' });
    expect(fake.state.calls.map((call) => call.operation)).not.toContain('projectDelete');
    expect(fake.state.projects).toHaveLength(1);

    await railway.deleteProject(id, markerFor('someone-else'));
    expect(fake.state.projects).toHaveLength(0);
  });

  it('asks for reconciliation when two projects claim the same app', async () => {
    const { railway } = provider();
    await railway.createProject('a', markerFor('p1'));
    await railway.createProject('b', markerFor('p1'));

    await expect(railway.findProject(markerFor('p1'))).rejects.toMatchObject({ code: 'reconciliation_required' });
  });

  it('never surfaces or logs provider messages', async () => {
    const { railway, fake, logger } = provider();
    fake.failNext('projectCreate', 'error');

    const error = await railway.createProject('a', markerFor('p1')).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(InfraError);
    expect((error as Error).message).not.toMatch(/token|leaked|internal/i);
    expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/leaked|abc/);
    expect(logger.error.mock.calls[0][1]).toEqual({
      operation: 'projectCreate',
      httpStatus: 200,
      codes: ['PROVIDER_ERROR'],
    });
  });

  it('retries read queries on a temporary outage but never resends a creating mutation', async () => {
    const { railway, fake } = provider();
    const id = await railway.createProject('a', markerFor('p1'));

    fake.failNext('project', 'unavailable');
    await expect(railway.inspectProject(id)).resolves.toMatchObject({ id });
    expect(fake.state.calls.filter((call) => call.operation === 'project')).toHaveLength(2);

    fake.failNext('serviceCreate', 'unavailable');
    await expect(railway.createImageService(id, 'Postgres', 'postgres:17')).rejects.toMatchObject({ retryable: true });
    expect(fake.state.calls.filter((call) => call.operation === 'serviceCreate')).toHaveLength(1);

    fake.failNext('serviceCreate', 'timeout');
    await expect(railway.createImageService(id, 'Postgres', 'postgres:17')).rejects.toMatchObject({ code: 'provider' });
    expect(fake.state.calls.filter((call) => call.operation === 'serviceCreate')).toHaveLength(2);
  });

  it('maps a rejected token to a configuration problem', async () => {
    const railway = new RailwayProvider({
      token: 'bad',
      workspaceId: 'ws',
      logger: { warn: vi.fn(), error: vi.fn() },
      transport: async () =>
        new Response(JSON.stringify({ errors: [{ extensions: { code: 'UNAUTHENTICATED' } }] }), { status: 200 }),
    });

    await expect(railway.findProject('x')).rejects.toMatchObject({ code: 'configuration', retryable: false });
  });

  it('creates environments, services, volumes, variables and domains', async () => {
    const { railway, fake } = provider();
    const projectId = await railway.createProject('a', markerFor('p1'));
    const devId = await railway.createEnvironment(projectId, 'dev');
    const serviceId = await railway.createRepoService(projectId, 'app', 'devr-it/todo', 'main');
    const scope = { projectId, environmentId: devId, serviceId };

    expect(await railway.findEnvironment(projectId, 'dev')).toBe(devId);
    expect(await railway.findService(projectId, 'app')).toBe(serviceId);
    expect(fake.state.services[0].source).toEqual({ repo: 'devr-it/todo' });

    await railway.connectBranch(scope, 'devr-it/todo', 'dev');
    await railway.connectBranch(scope, 'devr-it/todo', 'dev');
    expect(fake.state.triggers).toEqual([expect.objectContaining({ branch: 'dev', environmentId: devId })]);

    const volumeId = await railway.createVolume(scope, '/data');
    expect(await railway.findVolume(scope, '/data')).toBe(volumeId);

    await railway.upsertVariables(scope, { DATABASE_URL: '${{Postgres.DATABASE_URL}}' });
    expect(await railway.getVariables(scope)).toEqual({ DATABASE_URL: '${{Postgres.DATABASE_URL}}' });
    await expect(railway.upsertVariables(scope, { 'BAD NAME': 'x' })).rejects.toMatchObject({ code: 'invalid' });

    const url = await railway.serviceDomain(scope, 8080);
    expect(url).toMatch(/^https:\/\/app-\d+\.up\.railway\.app$/);
    expect(await railway.serviceDomain(scope, 8080)).toBe(url);

    const custom = await railway.createCustomDomain(scope, 'app.example.com', 8080);
    expect(custom.records[0]).toEqual({
      type: 'CNAME',
      host: 'app',
      value: 'xyz.up.railway.app',
      status: 'REQUIRES_UPDATE',
    });
    expect((await railway.findCustomDomain(scope, 'app.example.com'))?.id).toBe(custom.id);
  });

  it('rejects an address outside railway.app', async () => {
    const railway = new RailwayProvider({
      token: 't',
      workspaceId: 'w',
      transport: async () =>
        new Response(JSON.stringify({ data: { domains: { serviceDomains: [{ domain: 'evil.example.com' }] } } })),
    });

    await expect(
      railway.serviceDomain({ projectId: 'p', environmentId: 'e', serviceId: 's' }, 8080),
    ).rejects.toMatchObject({
      code: 'provider',
    });
  });

  it('reads deployments and redeploys', async () => {
    const { railway } = provider();
    const projectId = await railway.createProject('a', markerFor('p1'));
    const [production] = (await railway.inspectProject(projectId)).environments;
    const serviceId = await railway.createRepoService(projectId, 'app', 'o/r', 'main');
    const scope = { projectId, environmentId: production.id, serviceId };

    expect(await railway.latestDeployment(scope)).toBeNull();

    const first = await railway.deploy(scope);
    const second = await railway.redeploy(first);
    const list = await railway.deployments(scope);

    expect(list.map((item) => item.id)).toEqual([second, first]);
    expect(list[0]).toMatchObject({ status: 'SUCCESS', commitHash: 'a'.repeat(40) });
  });
});
