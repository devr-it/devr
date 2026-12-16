import { describe, expect, it, vi } from 'vitest';
import { fakeGitHub } from './fakes.test-helper';
import { commitFilesFromSnapshot, GitHubClient, tokenAuth, type GitHubAuth } from './github';

const quiet = { warn: vi.fn(), error: vi.fn() };

function client(fake = fakeGitHub(), auth: GitHubAuth = tokenAuth('ghp_secret')) {
  return { fake, github: new GitHubClient({ auth, transport: fake.transport, logger: quiet }) };
}

const text = (path: string, content: string) => ({ path, content, encoding: 'utf-8' as const });

describe('GitHubClient', () => {
  it('creates a private repository in the org and finds it again', async () => {
    const { github, fake } = client();

    const repo = await github.createRepo('devr-it', 'todo', {
      description: 'Built with Devr · devr-project:p1',
    });

    expect(repo).toMatchObject({ fullName: 'devr-it/todo', htmlUrl: 'https://github.com/devr-it/todo' });
    expect(fake.state.calls[0]).toMatchObject({
      method: 'POST',
      path: '/orgs/devr-it/repos',
      body: expect.objectContaining({ private: true, auto_init: true }),
      auth: 'Bearer ghp_secret',
    });
    expect((await github.getRepo('devr-it', 'todo'))?.description).toContain('devr-project:p1');
    expect(await github.getRepo('devr-it', 'missing')).toBeNull();
  });

  it('reports a taken name as a conflict', async () => {
    const { github, fake } = client();
    fake.createRepo('devr-it', 'todo', 'someone else');

    await expect(github.createRepo('devr-it', 'todo', { description: 'x' })).rejects.toMatchObject({
      code: 'conflict',
      retryable: false,
    });
  });

  it('commits a file tree to a branch: text inline, binary as blobs, nothing when unchanged', async () => {
    const { github, fake } = client();
    fake.createRepo('o', 'r', '');

    const first = await github.commitFiles(
      'o',
      'r',
      'main',
      [text('index.html', '<h1>Hi</h1>'), { path: 'logo.png', content: 'iVBORw0KGgo=', encoding: 'base64' }],
      'First version',
    );

    expect(first.changed).toBe(true);
    expect(fake.state.calls.filter((call) => call.path.endsWith('/git/blobs'))).toHaveLength(1);
    expect(fake.filesAt('o/r', 'main').map((file) => file.path)).toEqual(['index.html', 'logo.png']);

    const again = await github.commitFiles(
      'o',
      'r',
      'main',
      [text('index.html', '<h1>Hi</h1>'), { path: 'logo.png', content: 'iVBORw0KGgo=', encoding: 'base64' }],
      'Same',
    );
    expect(again).toEqual({ sha: first.sha, changed: false });
  });

  it('creates dev, promotes dev to main without conflicts and reverts', async () => {
    const { github, fake } = client();
    fake.createRepo('o', 'r', '');

    const v1 = await github.commitFiles('o', 'r', 'main', [text('a.txt', 'one')], 'v1');
    await github.createBranch('o', 'r', 'dev', v1.sha);

    const v2 = await github.commitFiles('o', 'r', 'dev', [text('a.txt', 'two')], 'v2');

    const published = await github.promote('o', 'r', 'dev', 'main', 'Publish');
    expect(published.changed).toBe(true);
    expect(fake.state.commits.get(published.sha)?.parents).toEqual([v1.sha, v2.sha]);
    expect(fake.filesAt('o/r', 'main')).toEqual([expect.objectContaining({ path: 'a.txt', content: 'two' })]);

    expect((await github.promote('o', 'r', 'dev', 'main', 'Publish')).changed).toBe(false);

    const reverted = await github.revertTo('o', 'r', 'main', v1.sha, 'Roll back');
    expect(reverted.changed).toBe(true);
    expect(fake.filesAt('o/r', 'main')).toEqual([expect.objectContaining({ content: 'one' })]);

    // After a roll back, publishing still ships exactly what is on dev.
    await github.promote('o', 'r', 'dev', 'main', 'Publish again');
    expect(fake.filesAt('o/r', 'main')).toEqual([expect.objectContaining({ content: 'two' })]);
  });

  it('keeps tokens and GitHub messages out of errors and logs', async () => {
    const { github, fake } = client();
    fake.createRepo('o', 'r', '');
    fake.failNext('GET', '/repos/o/r');
    quiet.error.mockClear();

    const error = (await github.getRepo('o', 'r').catch((cause: unknown) => cause)) as Error;

    expect(error.message).not.toMatch(/secret|ghp_/);
    expect(JSON.stringify(quiet.error.mock.calls)).not.toMatch(/secret|ghp_/);
    expect(quiet.error.mock.calls[0][1]).toEqual({ method: 'GET', route: '/repos/:owner/:repo', httpStatus: 502 });
  });

  it('asks the auth provider for a token on every request (GitHub App ready)', async () => {
    const tokens = ['t1', 't2'];
    const auth: GitHubAuth = { kind: 'app', token: vi.fn(async () => tokens.shift() ?? 't3') };
    const { github, fake } = client(fakeGitHub(), auth);
    fake.createRepo('o', 'r', '');

    await github.getRepo('o', 'r');
    await github.getRepo('o', 'r');

    expect(fake.state.calls.map((call) => call.auth)).toEqual(['Bearer t1', 'Bearer t2']);
  });

  it('rejects unsafe names before calling GitHub', async () => {
    const { github, fake } = client();

    await expect(github.getRepo('o', '../../user')).rejects.toMatchObject({ code: 'invalid' });
    expect(fake.state.calls).toHaveLength(0);
  });
});

describe('commitFilesFromSnapshot', () => {
  it('turns Studio files into repo files, leaving out secrets and build output', () => {
    const files = commitFilesFromSnapshot({
      chatIndex: 'm1',
      files: {
        '/home/project': { type: 'folder' },
        '/home/project/src/App.tsx': { type: 'file', content: 'export {}', isBinary: false },
        '/home/project/public/logo.png': { type: 'file', content: 'iVBORw0KGgo=', isBinary: true },
        '/home/project/.env': { type: 'file', content: 'SECRET=1', isBinary: false },
        '/home/project/.env.local': { type: 'file', content: 'SECRET=1', isBinary: false },
        '/home/project/.env.example': { type: 'file', content: 'SECRET=', isBinary: false },
        '/home/project/node_modules/x/index.js': { type: 'file', content: '', isBinary: false },
        '/home/project/dist/index.html': { type: 'file', content: '', isBinary: false },
        '/home/project/empty.bin': { type: 'file', content: '', isBinary: true },
      },
    });

    expect(files).toEqual([
      { path: '.env.example', content: 'SECRET=', encoding: 'utf-8' },
      { path: 'public/logo.png', content: 'iVBORw0KGgo=', encoding: 'base64' },
      { path: 'src/App.tsx', content: 'export {}', encoding: 'utf-8' },
    ]);
  });

  it('explains when there is nothing to publish', () => {
    expect(() => commitFilesFromSnapshot(null)).toThrow(/no saved files/);
    expect(() => commitFilesFromSnapshot({ files: {} })).toThrow(/no files/);
  });
});

describe('GitHub requests in Cloudflare Workers', () => {
  it('asks for manual redirects (Workers reject "error") and refuses any redirect', async () => {
    const seen: RequestInit[] = [];

    const github = new GitHubClient({
      auth: tokenAuth('ghp_secret'),
      logger: quiet,
      transport: async (_url, init) => {
        seen.push(init!);
        return new Response(null, { status: 301, headers: { Location: 'https://elsewhere.example/' } });
      },
    });

    await expect(github.whoAmI()).rejects.toMatchObject({ code: 'provider' });
    expect(seen[0].redirect).toBe('manual');
  });
});
