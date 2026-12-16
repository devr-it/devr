/*
 * GET /api/github-template: which repositories may be served, and the order in
 * which sources are tried (bundled copy, HEAD archive, GitHub API or the latest
 * release, then a named branch archive). Each test swaps fetch for a small URL
 * router of its own.
 */
import * as fc from 'fast-check';
import * as Zip from 'jszip';
import { afterEach, describe, beforeEach, expect, it, vi } from 'vitest';
import * as templateRoute from './api.github-template';
import * as constants from '~/utils/constants';

type Entry = { name: string; path: string; content: string };

const bundled = vi.hoisted(() => new Map<string, Entry[]>());

vi.mock('~/lib/.server/starter-templates', () => ({
  bundledTemplateFiles: (repo: string) => Promise.resolve(bundled.get(repo) ?? null),
}));

const ALLOWED = constants.STARTER_TEMPLATES.map((starter) => starter.githubRepo);
const REPO = ALLOWED[0];
const ARCHIVES = 'https://codeload.github.com';
const REST = 'https://api.github.com/repos';
const FAILED = 'Failed to fetch template files';

/** Context of a Worker deployment (it has waitUntil). */
const onWorker = (env: Record<string, string> = {}) => ({ cloudflare: { env, ctx: { waitUntil: () => undefined } } });

type Router = (url: string, init?: RequestInit) => Response | Promise<Response>;

function serve(router: Router) {
  const calls = vi.fn((url: string, init?: RequestInit) => Promise.resolve().then(() => router(url, init)));
  vi.stubGlobal('fetch', calls);

  return calls;
}

const status = (code: number) => new Response(null, { status: code });
const urlsOf = (calls: ReturnType<typeof serve>) => calls.mock.calls.map((call) => call[0]);

/** A GitHub-style archive: every entry sits under one top folder. */
function archiveOf(top: string, entries: Record<string, string | Uint8Array>): Promise<ArrayBuffer> {
  const zip = new Zip.default();

  for (const [inner, body] of Object.entries(entries)) {
    zip.file(`${top}/${inner}`, body);
  }

  return zip.generateAsync({ type: 'arraybuffer' });
}

async function get(repo: string | null, context: unknown = onWorker()) {
  const target = new URL('http://studio.test/api/github-template');

  if (repo !== null) {
    target.searchParams.set('repo', repo);
  }

  const res = await templateRoute.loader({ request: new Request(target), context });

  return { status: res.status, body: await res.json() };
}

function entry(path: string, content: string): Entry {
  return { name: path.slice(path.lastIndexOf('/') + 1), path, content };
}

/** API answers for a repo whose default branch is `branch` and whose tree lists nothing. */
function emptyApi(url: string, branch = 'main') {
  return url.endsWith('?recursive=1') ? Response.json({ tree: [] }) : Response.json({ default_branch: branch });
}

const resetFetch = () => vi.unstubAllGlobals();

beforeEach(() => {
  for (const tokenVar of ['GITHUB_TOKEN', 'VITE_GITHUB_ACCESS_TOKEN']) {
    vi.stubEnv(tokenVar, '');
  }

  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  bundled.clear();
  resetFetch();
  vi.unstubAllEnvs();
  vi.mocked(console.error).mockRestore();
  vi.mocked(console.warn).mockRestore();
});

describe('repository allowlist', () => {
  it('responds 400 when the repo parameter is missing', async () => {
    await expect(get(null)).resolves.toEqual({ status: 400, body: { error: 'Repository name is required' } });
  });

  it.each([
    ['someone/secret-project'],
    ['devr-it/template-react/../../etc'],
    ['DEVR-IT/TEMPLATE-REACT'],
    [' devr-it/template'],
  ])('responds 404 for %j and never calls GitHub', async (repo) => {
    const calls = serve(() => new Response('should not be fetched'));

    const answer = await get(repo, onWorker({ GITHUB_TOKEN: 'server-token' }));

    expect(answer.status).toBe(404);
    expect(answer.body).toEqual({ error: 'Unknown starter template' });
    expect(calls).not.toHaveBeenCalled();
  });

  it('rejects any repository name not in the starter list', async () => {
    const calls = serve(() => new Response('should not be fetched'));
    const outsider = fc.stringMatching(/^[A-Za-z0-9._/-]{1,32}$/).filter((name) => !ALLOWED.includes(name));

    await fc.assert(
      fc.asyncProperty(outsider, async (repo) => {
        expect((await get(repo)).status).toBe(404);
      }),
      { numRuns: 35 },
    );
    expect(calls).not.toHaveBeenCalled();
  });

  it('returns a bundled starter straight from memory, dropping .git entries, with no network', async () => {
    const calls = serve(() => status(500));
    bundled.set(REPO, [entry('app/entry.ts', 'run()'), entry('.git/ORIG_HEAD', 'abc'), entry('LICENSE', 'MIT')]);

    const answer = await get(REPO, {});

    expect(answer).toEqual({ status: 200, body: [entry('app/entry.ts', 'run()'), entry('LICENSE', 'MIT')] });
    expect(calls).not.toHaveBeenCalled();
  });
});

describe('fetching a starter on Cloudflare', () => {
  it('uses the HEAD archive alone and keeps only text files that pass the size rule (lockfiles exempt)', async () => {
    const zip = await archiveOf('tpl-HEAD', {
      'main.html': '<main></main>',
      '.env.sample': 'HOST=0.0.0.0',
      'icon.png': Uint8Array.of(137, 80, 0, 71),
      'big.md': 'm'.repeat(110_000),
      'yarn.lock': 'k'.repeat(110_000),
      '.git/HEAD': 'ref',
    });

    const calls = serve(() => new Response(zip));

    const answer = await get(REPO);

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual([
      entry('main.html', '<main></main>'),
      entry('.env.sample', 'HOST=0.0.0.0'),
      entry('yarn.lock', 'k'.repeat(110_000)),
    ]);
    expect(urlsOf(calls)).toEqual([`${ARCHIVES}/${REPO}/zip/HEAD`]);
  });

  it('falls back to the REST API, retrying anonymously whenever a token is refused', async () => {
    const tokenSource = fc.constantFrom('context', 'GITHUB_TOKEN', 'VITE_GITHUB_ACCESS_TOKEN', 'nowhere');

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ALLOWED),
        fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/),
        fc.tuple(fc.boolean(), fc.boolean(), fc.boolean()),
        tokenSource,
        async (repo, branch, refused, source) => {
          const token = 'ghp_example42';
          vi.stubEnv('GITHUB_TOKEN', source === 'GITHUB_TOKEN' ? token : '');
          vi.stubEnv('VITE_GITHUB_ACCESS_TOKEN', source === 'VITE_GITHUB_ACCESS_TOKEN' ? token : '');

          const steps: Array<[string, unknown]> = [
            [`${REST}/${repo}`, { default_branch: branch }],
            [
              `${REST}/${repo}/git/trees/${branch}?recursive=1`,
              { tree: [{ type: 'blob', path: 'src/a.txt', size: 3 }] },
            ],
            [`${REST}/${repo}/contents/src/a.txt`, { content: btoa('abc') }],
          ];

          const seen: Array<[string, string | null]> = [];

          serve((url, init) => {
            if (url.startsWith(ARCHIVES)) {
              return status(500);
            }

            const auth = new Headers(init?.headers).get('Authorization');
            const at = steps.findIndex((step) => step[0] === url);
            seen.push([url, auth]);

            if (at < 0) {
              throw new Error(`unexpected ${url}`);
            }

            return refused[at] && auth ? status(401) : Response.json(steps[at][1]);
          });

          const ctx = onWorker(source === 'context' ? { GITHUB_TOKEN: token } : {});
          const answer = await get(repo, ctx);
          const bearer = source === 'nowhere' ? null : `Bearer ${token}`;

          const expected: Array<[string, string | null]> = [];

          steps.forEach(([url], n) => {
            expected.push([url, bearer]);

            if (bearer && refused[n]) {
              expected.push([url, null]);
            }
          });

          expect(answer).toEqual({ status: 200, body: [entry('src/a.txt', 'abc')] });
          expect(seen).toEqual(expected);
        },
      ),
      { numRuns: 25 },
    );
  });

  it('sends a User-Agent and the v3 JSON Accept header to the API', async () => {
    const sent: Array<[string | null, string | null]> = [];

    serve((url, init) => {
      if (url.startsWith(ARCHIVES)) {
        return status(500);
      }

      const h = new Headers(init?.headers);
      sent.push([h.get('User-Agent'), h.get('Accept')]);

      return emptyApi(url);
    });

    expect(await get(REPO)).toEqual({ status: 200, body: [] });
    expect(sent).toEqual(Array(2).fill(['devr-app', 'application/vnd.github.v3+json']));
  });

  it('treats a Pages deployment (CF_PAGES set) as Cloudflare even with no waitUntil', async () => {
    const calls = serve((url) => (url.startsWith(ARCHIVES) ? status(500) : emptyApi(url)));

    await get(REPO, { cloudflare: { env: { CF_PAGES: '1' } } });

    expect(urlsOf(calls)).toContain(`${REST}/${REPO}`);
    expect(urlsOf(calls).filter((url) => url.endsWith('/releases/latest'))).toEqual([]);
  });

  it('downloads the master archive when the API is limited and there is no main branch', async () => {
    const zip = await archiveOf('tpl-master', { 'app.js': 'start()' });

    const calls = serve((url) => {
      if (url === `${ARCHIVES}/${REPO}/zip/HEAD`) {
        return status(503);
      }

      if (url === `${REST}/${REPO}`) {
        return status(403);
      }

      return url.endsWith('/refs/heads/main') ? status(404) : new Response(zip);
    });

    expect((await get(REPO)).body).toEqual([entry('app.js', 'start()')]);
    expect(urlsOf(calls).at(-1)).toBe(`${ARCHIVES}/${REPO}/zip/refs/heads/master`);
  });

  it('gives a clear error when no main or master archive exists either', async () => {
    serve((url) => {
      if (url === `${REST}/${REPO}`) {
        return status(429);
      }

      return status(url.includes('/refs/heads/') ? 404 : 500);
    });

    const answer = await get(REPO);

    expect(answer.status).toBe(500);
    expect(answer.body).toEqual({ error: FAILED, details: `No main or master branch archive found for ${REPO}` });
  });

  it('reports a repository GitHub does not know as a 500 naming the 404', async () => {
    serve((url) => status(url.startsWith(REST) ? 404 : 500));

    const answer = await get(REPO);

    expect(answer.status).toBe(500);
    expect(answer.body).toEqual({ error: FAILED, details: `Repository not found (HTTP 404): ${REPO}` });
  });

  it('leaves out folders, oversized blobs and files the contents API fails on', async () => {
    serve((url) => {
      if (url === `${REST}/${REPO}`) {
        return Response.json({ default_branch: 'develop' });
      }

      if (url.endsWith('/git/trees/develop?recursive=1')) {
        const tree = [
          { type: 'tree', path: 'pkg', size: 0 },
          { type: 'blob', path: 'pkg/good.ts', size: 5 },
          { type: 'blob', path: 'pkg/flaky.ts', size: 5 },
          { type: 'blob', path: 'clip.mov', size: 750_000 },
        ];
        return Response.json({ tree });
      }

      return url === `${REST}/${REPO}/contents/pkg/good.ts` ? Response.json({ content: btoa('works') }) : status(500);
    });

    expect((await get(REPO)).body).toEqual([entry('pkg/good.ts', 'works')]);
  });

  it('fetches many files in batches while preserving tree order', async () => {
    const names = Array.from({ length: 13 }, (_, n) => `doc-${String.fromCharCode(97 + n)}.txt`);

    serve((url) => {
      if (url.startsWith(ARCHIVES)) {
        return status(500);
      }

      if (url === `${REST}/${REPO}`) {
        return Response.json({ default_branch: 'main' });
      }

      if (url.includes('/git/trees/')) {
        return Response.json({ tree: names.map((path) => ({ type: 'blob', path, size: 4 })) });
      }

      const asked = url.slice(url.indexOf('/contents/') + '/contents/'.length);

      return Response.json({ content: btoa(`body:${asked}`) });
    });

    expect((await get(REPO)).body).toEqual(names.map((name) => entry(name, `body:${name}`)));
  });
});

describe('fetching a starter elsewhere (no Cloudflare)', () => {
  it('after the HEAD archive fails, downloads the zipball of the latest release', async () => {
    const zip = await archiveOf('org-tpl-9f8e7d', { 'run.py': 'print("hi")' });
    const zipball = `${REST}/${REPO}/zipball/v3.0.1`;

    const calls = serve((url) => {
      if (url.endsWith('/releases/latest')) {
        return Response.json({ zipball_url: zipball });
      }

      return url === zipball ? new Response(zip) : status(500);
    });

    expect((await get(REPO, {})).body).toEqual([entry('run.py', 'print("hi")')]);
    expect(urlsOf(calls)).toEqual([`${ARCHIVES}/${REPO}/zip/HEAD`, `${REST}/${REPO}/releases/latest`, zipball]);
  });

  it.each([[403], [404]])('switches to the main archive when the release lookup gives %i', async (code) => {
    const zip = await archiveOf('tpl-main', { 'run.py': 'print("main")' });

    serve((url) => {
      if (url.endsWith('/zip/HEAD')) {
        throw new TypeError('network down');
      }

      return url.endsWith('/releases/latest') ? status(code) : new Response(zip);
    });

    expect((await get(REPO, {})).body).toEqual([entry('run.py', 'print("main")')]);
  });

  it('passes through other release lookup failures with their status', async () => {
    serve((url) => status(url.endsWith('/releases/latest') ? 504 : 500));

    const answer = await get(REPO, {});

    expect(answer.status).toBe(500);
    expect(String((answer.body as { details: string }).details)).toMatch(/^GitHub API error: 504/);
  });

  it('reports when the release zipball itself cannot be fetched', async () => {
    const zipball = `${REST}/${REPO}/zipball/v7`;

    serve((url) => {
      if (url.endsWith('/releases/latest')) {
        return Response.json({ zipball_url: zipball });
      }

      return status(url === zipball ? 451 : 500);
    });

    expect((await get(REPO, {})).body).toEqual({ error: FAILED, details: 'Failed to fetch release zipball: 451' });
  });
});
