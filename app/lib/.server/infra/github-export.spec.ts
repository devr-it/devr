import { describe, expect, it, vi } from 'vitest';
import { fakeGitHub } from './fakes.test-helper';
import { GitHubClient, tokenAuth } from './github';
import { createGithubExportHandler, readExportPayload, recordExportFailure } from './github-export';
import { memoryHostingStore } from './hosting-store';
import { memoryJobQueue, runNext, type Job } from './jobs';
import { markerFor } from './railway';
import { githubDestination, type GithubCodeConfig } from '~/lib/team/hosting';

const quiet = { warn: vi.fn(), error: vi.fn() };

const SNAPSHOT = {
  files: {
    '/home/project/package.json': { type: 'file', content: '{"name":"expenses"}', isBinary: false },
    '/home/project/src/App.tsx': { type: 'file', content: 'export default 1', isBinary: false },
    '/home/project/.env': { type: 'file', content: 'SECRET=1', isBinary: false },
    '/home/project/node_modules/x/index.js': { type: 'file', content: 'x', isBinary: false },
  },
};

const perApp: GithubCodeConfig = {
  ownerKind: 'org',
  owner: 'acme',
  layout: 'repo-per-app',
  repoPattern: '{app}',
  repo: '',
  folderPattern: 'apps/{app}',
  branch: 'main',
};

function setup(login = 'octo') {
  const github = fakeGitHub({ login, orgs: ['acme'] });
  const hosting = memoryHostingStore();

  const handler = createGithubExportHandler({
    hosting,
    snapshot: async () => SNAPSHOT,
    github: async () => new GitHubClient({ auth: tokenAuth('gh'), transport: github.transport, logger: quiet }),
  });

  const job = (config: GithubCodeConfig): Job => ({
    id: 'j1',
    kind: 'github-export',
    projectId: 'p1',
    payload: { destination: githubDestination(config, 'expenses'), message: 'Add totals' },
    attempts: 1,
    maxAttempts: 8,
    createdBy: null,
  });

  return { github, hosting, handler, job };
}

describe('saving code to GitHub', () => {
  it('creates a private repository for the app and saves the files, without secrets or build output', async () => {
    const { github, hosting, handler, job } = setup();

    await handler(job(perApp), { heartbeat: async () => undefined });

    expect(github.state.repos.get('acme/expenses')?.description).toContain(markerFor('p1'));
    expect(github.filesAt('acme/expenses', 'main').map((file) => file.path)).toEqual(['package.json', 'src/App.tsx']);
    expect(hosting.projects.p1.export).toMatchObject({
      status: 'published',
      where: 'acme/expenses',
      repoUrl: 'https://github.com/acme/expenses',
      branch: 'main',
      error: null,
    });
    expect(hosting.projects.p1.export?.commitUrl).toMatch(
      /^https:\/\/github\.com\/acme\/expenses\/commit\/[0-9a-f]{40}$/,
    );
  });

  it('never writes over a repository with the same name that Devr didn’t make for this app', async () => {
    const { github, handler, job } = setup();
    github.createRepo('acme', 'expenses', 'Someone else’s project');

    await expect(handler(job(perApp), { heartbeat: async () => undefined })).rejects.toThrow('wasn’t made by Devr');
    expect(github.filesAt('acme/expenses', 'main').map((file) => file.path)).toEqual(['README.md']);
  });

  it('uses the token’s own account when no organization is given', async () => {
    const { github, handler, job } = setup('ada');

    await handler(job({ ...perApp, ownerKind: 'user', owner: '' }), { heartbeat: async () => undefined });

    expect(github.state.repos.has('ada/expenses')).toBe(true);
    expect(github.state.calls.some((call) => call.method === 'POST' && call.path === '/user/repos')).toBe(true);
  });

  it('in a shared repository, changes only the app’s folder and creates the branch if needed', async () => {
    const { github, hosting, handler, job } = setup();
    github.createRepo('acme', 'tools', 'shared');

    const shared: GithubCodeConfig = { ...perApp, layout: 'one-repo', repo: 'tools', branch: 'devr' };

    await handler(job(shared), { heartbeat: async () => undefined });

    const paths = github
      .filesAt('acme/tools', 'devr')
      .map((file) => file.path)
      .sort();
    expect(paths).toEqual(['README.md', 'apps/expenses/package.json', 'apps/expenses/src/App.tsx']);
    expect(github.filesAt('acme/tools', 'main').map((file) => file.path)).toEqual(['README.md']);
    expect(hosting.projects.p1.export?.where).toBe('acme/tools/apps/expenses');
  });

  it('removes files from the app’s folder that the app no longer has', async () => {
    const { github, handler, job, hosting } = setup();
    github.createRepo('acme', 'tools', 'shared');

    const shared: GithubCodeConfig = { ...perApp, layout: 'one-repo', repo: 'tools' };
    await handler(job(shared), { heartbeat: async () => undefined });

    const smaller = createGithubExportHandler({
      hosting,
      snapshot: async () => ({ files: { '/home/project/package.json': SNAPSHOT.files['/home/project/package.json'] } }),
      github: async () => new GitHubClient({ auth: tokenAuth('gh'), transport: github.transport, logger: quiet }),
    });
    await smaller(job(shared), { heartbeat: async () => undefined });

    expect(
      github
        .filesAt('acme/tools', 'main')
        .map((file) => file.path)
        .sort(),
    ).toEqual(['README.md', 'apps/expenses/package.json']);
  });

  it('a shared repository must exist already', async () => {
    const { handler, job } = setup();

    await expect(
      handler(job({ ...perApp, layout: 'one-repo', repo: 'missing' }), { heartbeat: async () => undefined }),
    ).rejects.toThrow('can’t find acme/missing');
  });

  it('refuses a payload that was tampered with', () => {
    expect(() => readExportPayload({ destination: { owner: 'acme', repo: '../x', branch: 'main' } })).toThrow();
    expect(() =>
      readExportPayload({ destination: { owner: 'acme', repo: 'x', branch: 'main', path: '../../etc' } }),
    ).toThrow();
  });

  it('a failure that gives up is shown on the app’s page', async () => {
    const { github, hosting } = setup();
    const queue = memoryJobQueue();
    queue.add('github-export', 'p1', { destination: githubDestination(perApp, 'expenses') }, 1);

    const failing = fakeGitHub({ rejectToken: true });
    await runNext(
      queue,
      {
        'github-export': createGithubExportHandler({
          hosting,
          snapshot: async () => SNAPSHOT,
          github: async () => new GitHubClient({ auth: tokenAuth('gh'), transport: failing.transport, logger: quiet }),
        }),
      },
      { workerId: 'w', logger: quiet, onFailed: (job, message) => recordExportFailure(hosting, job, message) },
    );

    expect(hosting.projects.p1.export).toMatchObject({ status: 'failed', error: expect.stringContaining('token') });
    expect(github.state.calls).toEqual([]);
  });
});
