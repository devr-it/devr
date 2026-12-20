import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GitHubError,
  findRepositories,
  getViewer,
  listRepositories,
  pushProject,
  repositoryName,
  type GitHubRepo,
} from './api';

type Call = { method: string; url: string; body?: any; auth: string | null };

/** A tiny GitHub: answers by "METHOD path" and records every call. */
function fakeGitHub(routes: Record<string, (body: any) => [number, unknown]>) {
  const calls: Call[] = [];

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const path = url.replace('https://api.github.com', '');
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url: path, body, auth: new Headers(init.headers).get('Authorization') });

      const route = routes[`${method} ${path}`] ?? routes[`${method} ${path.split('?')[0]}`];
      const [status, payload] = route ? route(body) : [404, { message: 'Not Found' }];

      return new Response(status === 204 ? null : JSON.stringify(payload), { status });
    }),
  );

  return calls;
}

const repo = (name: string, extra: Partial<GitHubRepo> = {}): GitHubRepo => ({
  id: name.length,
  name,
  full_name: `ada/${name}`,
  owner: { login: 'ada' },
  private: true,
  description: null,
  html_url: `https://github.com/ada/${name}`,
  clone_url: `https://github.com/ada/${name}.git`,
  default_branch: 'main',
  language: null,
  pushed_at: null,
  archived: false,
  ...extra,
});

afterEach(() => vi.unstubAllGlobals());

describe('requests', () => {
  it('sends the token only to GitHub, as a bearer token', async () => {
    const calls = fakeGitHub({ 'GET /user': () => [200, { login: 'ada' }] });

    await expect(getViewer('tok')).resolves.toMatchObject({ login: 'ada' });
    expect(calls).toEqual([{ method: 'GET', url: '/user', body: undefined, auth: 'Bearer tok' }]);
  });

  it.each([
    [401, {}, 'did not accept this token'],
    [403, { message: 'API rate limit exceeded' }, 'limiting requests'],
    [403, { message: 'Resource not accessible' }, '"repo" scope'],
    [422, { message: 'Validation Failed', errors: [{ message: 'name already exists' }] }, 'name already exists'],
  ])('explains a %i answer', async (status, payload, text) => {
    fakeGitHub({ 'GET /user': () => [status, payload] });

    const failure = await getViewer('tok').catch((error) => error);
    expect(failure).toBeInstanceOf(GitHubError);
    expect(failure.status).toBe(status);
    expect(failure.message).toContain(text);
  });

  it('explains a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(getViewer('tok')).rejects.toThrow('Could not reach GitHub');
  });

  it('pages through repositories until a short page', async () => {
    const page = (n: number, count: number) => Array.from({ length: count }, (_, i) => repo(`r${n}-${i}`));
    const calls = fakeGitHub({});
    const responses = [page(1, 100), page(2, 3)];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push({ method: 'GET', url, auth: null });
        return Response.json(responses.shift());
      }),
    );

    expect(await listRepositories('tok')).toHaveLength(103);
    expect(calls).toHaveLength(2);
  });
});

describe('helpers', () => {
  it('finds repositories by every word of the query', () => {
    const repos = [repo('crm', { description: 'Sales pipeline' }), repo('booking', { language: 'Python' })];

    expect(findRepositories(repos, '').map((item) => item.name)).toEqual(['crm', 'booking']);
    expect(findRepositories(repos, 'sales').map((item) => item.name)).toEqual(['crm']);
    expect(findRepositories(repos, 'ada python').map((item) => item.name)).toEqual(['booking']);
    expect(findRepositories(repos, 'nothing')).toEqual([]);
  });

  it.each([
    ['My CRM!', 'my-crm'],
    ['  Café booking  ', 'cafe-booking'],
    ['..hidden..', 'hidden'],
    ['!!!', 'devr-project'],
    ['ok_name.v2', 'ok_name.v2'],
  ])('turns %j into the repository name %j', (title, name) => {
    expect(repositoryName(title)).toBe(name);
  });
});

describe('pushProject', () => {
  const files = {
    'src/App.tsx': { content: 'export default 1;', encoding: 'utf-8' as const },
    'public/logo.png': { content: 'iVBORw0KGgo=', encoding: 'base64' as const },
  };

  function gitData(extra: Record<string, (body: any) => [number, unknown]> = {}) {
    let blob = 0;

    return fakeGitHub({
      'GET /user': () => [200, { login: 'ada' }],
      'GET /repos/ada/crm/git/ref/heads/main': () => [200, { object: { sha: 'base' } }],
      'POST /repos/ada/crm/git/blobs': () => [201, { sha: `blob${++blob}` }],
      'POST /repos/ada/crm/git/trees': () => [201, { sha: 'tree' }],
      'POST /repos/ada/crm/git/commits': () => [
        201,
        { sha: 'commit', html_url: 'https://github.com/ada/crm/commit/commit' },
      ],
      'PATCH /repos/ada/crm/git/refs/heads/main': () => [200, {}],
      ...extra,
    });
  }

  it('creates a missing repository, then commits exactly the given files', async () => {
    const calls = gitData({ 'POST /user/repos': (body) => [201, repo(body.name, { private: body.private })] });
    const steps: string[] = [];

    const result = await pushProject('tok', { name: 'crm', private: true, message: 'First', files }, (step) =>
      steps.push(step),
    );

    expect(result).toMatchObject({ created: true, commitUrl: 'https://github.com/ada/crm/commit/commit' });
    expect(calls.find((call) => call.url === '/user/repos')?.body).toMatchObject({
      name: 'crm',
      private: true,
      auto_init: true,
    });

    const blobs = calls.filter((call) => call.url.endsWith('/git/blobs')).map((call) => call.body);
    expect(blobs).toEqual(
      expect.arrayContaining([
        { content: 'export default 1;', encoding: 'utf-8' },
        { content: 'iVBORw0KGgo=', encoding: 'base64' },
      ]),
    );

    const tree = calls.find((call) => call.url.endsWith('/git/trees'))?.body;
    expect(tree.base_tree).toBeUndefined();
    expect(tree.tree.map((entry: { path: string }) => entry.path)).toEqual(['public/logo.png', 'src/App.tsx']);

    expect(calls.find((call) => call.url.endsWith('/git/commits'))?.body).toEqual({
      message: 'First',
      tree: 'tree',
      parents: ['base'],
    });
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { sha: 'commit' } });
    expect(steps).toContain('Creating the repository');
    expect(steps).toContain('Uploading files (2 of 2)');
  });

  it('adds a commit to an existing repository without creating one', async () => {
    const calls = gitData({ 'GET /repos/ada/crm': () => [200, repo('crm')] });

    const result = await pushProject('tok', { name: 'crm', private: false, message: 'Update', files });

    expect(result.created).toBe(false);
    expect(calls.some((call) => call.url === '/user/repos')).toBe(false);
  });

  it('stops on errors other than a missing repository', async () => {
    gitData({ 'GET /repos/ada/crm': () => [403, { message: 'Resource not accessible' }] });

    await expect(pushProject('tok', { name: 'crm', private: true, message: 'x', files })).rejects.toThrow(
      '"repo" scope',
    );
  });

  it('refuses an empty project', async () => {
    await expect(pushProject('tok', { name: 'crm', private: true, message: 'x', files: {} })).rejects.toThrow(
      'no files',
    );
  });
});
