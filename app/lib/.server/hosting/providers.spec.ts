import { describe, expect, it } from 'vitest';
import {
  codeProvider,
  ComingSoonError,
  computeProvider,
  connectionProvider,
  databaseProvider,
  filesProvider,
  testGithub,
  testRailway,
} from './providers';
import { fakeGitHub, fakeRailway } from '~/lib/.server/infra/fakes.test-helper';
import type { HttpTransport } from '~/lib/.server/infra/http';
import { COMPUTE_PROVIDERS, DATABASE_PROVIDERS, FILES_PROVIDERS, WORKING_PROVIDERS } from '~/lib/team/hosting';

const unreachable: HttpTransport = async () => {
  throw new TypeError('fetch failed');
};

describe('slot providers', () => {
  it('routes Publish by compute: app host in the browser, Railway through the worker', () => {
    expect(computeProvider('devr').publishStep()).toEqual({ kind: 'client-build' });
    expect(computeProvider('railway').publishStep()).toEqual({ kind: 'job', job: 'provision-or-publish' });
    expect(codeProvider('github').publishStep()).toEqual({ kind: 'job', job: 'github-export' });
    expect(codeProvider('none').publishStep()).toBeNull();
  });

  it('coming-soon providers do nothing and say so', async () => {
    for (const id of COMPUTE_PROVIDERS.filter((item) => !WORKING_PROVIDERS.compute.includes(item))) {
      expect(computeProvider(id).comingSoon).toBe(true);
      expect(() => computeProvider(id).publishStep()).toThrow(ComingSoonError);
    }

    for (const id of DATABASE_PROVIDERS.filter((item) => !WORKING_PROVIDERS.database.includes(item))) {
      await expect(databaseProvider(id).createForApp('a1', 'production')).rejects.toThrow('coming soon');
    }

    for (const id of FILES_PROVIDERS.filter((item) => item !== 'devr')) {
      await expect(filesProvider(id).storageFor('a1')).rejects.toThrow('coming soon');
    }

    expect(await connectionProvider('vercel').testConnection({ secrets: {} })).toMatchObject({ ok: false });
  });

  it('every app gets its own database: built-in data space, or DATABASE_URL to its own Railway Postgres', async () => {
    expect(await databaseProvider('devr').createForApp('a1', 'dev')).toMatchObject({
      kind: 'builtin',
      variables: {},
    });

    const railway = await databaseProvider('railway-postgres').createForApp('a1', 'production');
    expect(railway.kind).toBe('url');
    expect(railway.variables.DATABASE_URL).toBe('${{Postgres.DATABASE_URL}}');
    expect(railway.isolation).toContain('its own Railway project');
  });
});

describe('Test connection: GitHub', () => {
  it('passes with a working token and a visible organization', async () => {
    const github = fakeGitHub({ login: 'ada', orgs: ['acme'] });

    const result = await testGithub(
      'ghp_x',
      { ownerKind: 'org', owner: 'acme', layout: 'repo-per-app', repoPattern: '{app}', branch: 'main' },
      github.transport,
    );

    expect(result.ok).toBe(true);
    expect(result.message).toContain('ada');
    expect(github.state.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('explains a wrong token in plain words', async () => {
    const result = await testGithub('bad', undefined, fakeGitHub({ rejectToken: true }).transport);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('didn’t accept') });
  });

  it('spots a classic token without the repo access', async () => {
    const result = await testGithub('ghp_x', undefined, fakeGitHub({ scopes: ['read:user'] }).transport);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('“repo” access');
  });

  it('accepts fine-grained tokens (no scopes header)', async () => {
    expect((await testGithub('github_pat_x', undefined, fakeGitHub({ scopes: null }).transport)).ok).toBe(true);
  });

  it('says when the organization can’t be found', async () => {
    const result = await testGithub(
      'ghp_x',
      { ownerKind: 'org', owner: 'nope', layout: 'repo-per-app', repoPattern: '{app}', branch: 'main' },
      fakeGitHub({ orgs: [] }).transport,
    );
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('Can’t find the organization “nope”') });
  });

  it('checks a shared repository exists and can be written to', async () => {
    const config = { ownerKind: 'org', owner: 'acme', layout: 'one-repo', repo: 'tools', folderPattern: 'apps/{app}' };
    const github = fakeGitHub({ orgs: ['acme'] });

    expect((await testGithub('ghp_x', config, github.transport)).message).toContain('Can’t find acme/tools');

    github.createRepo('acme', 'tools', 'shared');
    expect(await testGithub('ghp_x', { ...config, branch: 'devr' }, github.transport)).toMatchObject({
      ok: true,
      checks: expect.arrayContaining([
        expect.objectContaining({
          label: 'Repository',
          detail: expect.stringContaining('created on the first publish'),
        }),
      ]),
    });

    github.denyPush('acme/tools');
    expect((await testGithub('ghp_x', config, github.transport)).message).toContain('isn’t allowed to save');
  });

  it('asks for a token first when there is none', async () => {
    expect((await testGithub('', undefined, unreachable)).message).toContain('no GitHub token');
  });

  it('says when GitHub can’t be reached', async () => {
    expect((await testGithub('ghp_x', undefined, unreachable)).ok).toBe(false);
  });
});

describe('Test connection: Railway', () => {
  it('passes when Railway lists the workspace, and creates nothing', async () => {
    const railway = fakeRailway();

    const result = await testRailway(
      { RAILWAY_API_TOKEN: 'rw', RAILWAY_WORKSPACE_ID: 'ws-1', GITHUB_TOKEN: 'gh' },
      railway.transport,
    );

    expect(result.ok).toBe(true);
    expect(railway.state.projects).toEqual([]);
  });

  it('reminds that Railway needs GitHub too', async () => {
    const result = await testRailway(
      { RAILWAY_API_TOKEN: 'rw', RAILWAY_WORKSPACE_ID: 'ws-1' },
      fakeRailway().transport,
    );
    expect(result.ok).toBe(false);
    expect(result.checks[0].ok).toBe(true);
    expect(result.message).toContain('Connect GitHub as well');
  });

  it('asks for the workspace ID when it is missing', async () => {
    expect((await testRailway({ RAILWAY_API_TOKEN: 'rw' }, unreachable)).message).toContain('workspace ID');
  });

  it('explains a token Railway refuses', async () => {
    const refusing: HttpTransport = async () =>
      new Response(JSON.stringify({ errors: [{ extensions: { code: 'UNAUTHENTICATED' } }] }), { status: 200 });

    const result = await testRailway({ RAILWAY_API_TOKEN: 'rw', RAILWAY_WORKSPACE_ID: 'ws-1' }, refusing);

    expect(result.ok).toBe(false);
    expect(result.message).toContain('didn’t accept this token for that workspace');
  });
});
