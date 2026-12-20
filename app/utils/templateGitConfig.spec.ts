import * as fc from 'fast-check';
import Zip from 'jszip';
import { it, expect, describe, vi, beforeEach as before, afterEach as after } from 'vitest';
import { getTemplates as buildStarter } from './selectStarterTemplate';
import * as route from '~/routes/api.github-template';

/*
 * Names that start with ".git" (.gitignore, .github/…, .gitkeep) are project
 * files; ".git" itself and anything under ".git/" is repository metadata and
 * must never reach a project. These cases follow one starter through every
 * GitHub source the template route can fall back to, and on into the chat
 * messages built from it.
 */

vi.mock(import('~/utils/constants'), async () => ({
  STARTER_TEMPLATES: Array.of({
    name: 'Sample Kit',
    label: 'Sample',
    description: 'fixture',
    repo: 'octo-org/sample-kit',
    icon: '',
    tags: [],
  }),
}));

const SLUG = 'octo-org/sample-kit';
const KIT = 'Sample Kit';
const API_BASE = ['https://api.github.com', 'repos', SLUG].join('/');
const ARCHIVE_BASE = ['https://codeload.github.com', SLUG].join('/');
const HEAD_ZIP = `${ARCHIVE_BASE}/zip/HEAD`;
const branchZip = (b: string) => `${ARCHIVE_BASE}/zip/refs/heads/${b}`;

type Entry = { path: string; content: string };

const projectFiles: Entry[] = [
  { path: 'package.json', content: JSON.stringify({ name: 'sample-kit', scripts: { dev: 'vite --host' } }) },
  { path: '.gitignore', content: 'build/\n.env' },
  { path: '.gitattributes', content: '* text=auto' },
  { path: '.gitkeep', content: '' },
  { path: '.github/workflows/ci.yml', content: 'on: push' },
  { path: 'docs/.gitmodules-readme.txt', content: 'about submodules' },
];

const repoMetadata: Entry[] = [
  { path: '.git', content: 'gitdir: /elsewhere' },
  { path: '.git/HEAD', content: 'ref: refs/heads/trunk' },
  { path: '.git/config', content: '[core] bare = false' },
];

const wholeRepo = [...projectFiles, ...repoMetadata];
const keptSorted = projectFiles.map((e) => e.path).sort();

const withName = (e: Entry) => ({ name: e.path.split('/').pop()!, path: e.path, content: e.content });

async function packed(entries: Entry[], top = 'octo-org-sample-kit-9f8e7d') {
  const z = new Zip();
  entries.forEach((e) => z.file(`${top}/${e.path}`, e.content, { createFolders: false }));

  return z.generateAsync({ type: 'arraybuffer' });
}

type Handler = () => Response | Promise<Response>;

/** Replaces fetch: only the listed URLs answer, everything else rejects. Returns the URLs asked for. */
function network(handlers: Record<string, Handler>) {
  const asked: string[] = [];

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
    const href = target instanceof Request ? target.url : String(target);
    asked.push(href);

    const handler = handlers[href];

    if (handler === undefined) {
      throw new Error(`no fake for ${href}`);
    }

    return handler();
  });

  return asked;
}

const missing = () => new Response(null, { status: 404 });
const serveZip = (bytes: ArrayBuffer) => () => new Response(bytes);

function contentsApi(entries: Entry[]): Record<string, Handler> {
  const tree = [
    { path: 'docs', type: 'tree' },
    ...entries.map((e) => ({ path: e.path, type: 'blob', size: e.content.length })),
  ];

  const handlers: Record<string, Handler> = {
    [API_BASE]: () => Response.json({ default_branch: 'trunk' }),
    [`${API_BASE}/git/trees/trunk?recursive=1`]: () => Response.json({ tree }),
  };

  entries.forEach((e) => {
    handlers[`${API_BASE}/contents/${e.path}`] = () => Response.json({ content: btoa(e.content) });
  });

  return handlers;
}

function hitRoute(context: unknown = {}, repo: string | null = SLUG) {
  const qs = repo === null ? '' : `?repo=${encodeURIComponent(repo)}`;
  return route.loader({ request: new Request(`http://studio.test/api/github-template${qs}`), context });
}

async function servedPaths(context: unknown = {}) {
  const res = await hitRoute(context);
  expect(res.status).toBe(200);

  return ((await res.json()) as Entry[]).map((e) => e.path).sort();
}

before(() => {
  for (const key of ['GITHUB_TOKEN', 'VITE_GITHUB_ACCESS_TOKEN']) {
    vi.stubEnv(key, '');
  }

  for (const level of ['warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }

  network({});
});

after(() => void (vi.unstubAllEnvs(), vi.restoreAllMocks()));

describe('template route – input checks', () => {
  it('answers 400 without a repo parameter', async () => {
    expect((await hitRoute({}, null)).status).toBe(400);
  });

  it('answers 404 for a repo that is not a registered starter, and makes no request', async () => {
    const asked = network({});
    const res = await hitRoute({}, 'stranger/secret');

    expect(res.status).toBe(404);
    expect(asked).toEqual([]);
  });

  it('answers 500 with details when no source works', async () => {
    network({
      [HEAD_ZIP]: missing,
      [`${API_BASE}/releases/latest`]: () => new Response('down', { status: 503, statusText: 'Unavailable' }),
    });

    const res = await hitRoute();
    const payload = (await res.json()) as { error: string; details: string };

    expect(res.status).toBe(500);
    expect(payload.details).toContain('503');
  });
});

describe('template route – each source keeps .git-like project files and drops metadata', () => {
  it('serves the HEAD archive with a single request', async () => {
    const asked = network({ [HEAD_ZIP]: serveZip(await packed(wholeRepo)) });

    expect(await servedPaths()).toEqual(keptSorted);
    expect(asked).toEqual([HEAD_ZIP]);
  });

  it('falls back to the latest release zipball', async () => {
    const ball = `${API_BASE}/zipball/v3.1.4`;
    network({
      [HEAD_ZIP]: missing,
      [`${API_BASE}/releases/latest`]: () => Response.json({ zipball_url: ball }),
      [ball]: serveZip(await packed(wholeRepo)),
    });

    expect(await servedPaths()).toEqual(keptSorted);
  });

  it('falls back to the main branch archive when there is no release', async () => {
    network({
      [HEAD_ZIP]: missing,
      [`${API_BASE}/releases/latest`]: missing,
      [branchZip('main')]: serveZip(await packed(wholeRepo)),
    });

    expect(await servedPaths()).toEqual(keptSorted);
  });

  it('falls back to master when main is missing too', async () => {
    network({
      [HEAD_ZIP]: missing,
      [`${API_BASE}/releases/latest`]: missing,
      [branchZip('main')]: missing,
      [branchZip('master')]: serveZip(await packed(wholeRepo)),
    });

    expect(await servedPaths()).toEqual(keptSorted);
  });

  it.each([
    ['a worker execution context', { cloudflare: { ctx: { waitUntil: () => undefined } } }],
    ['a Pages env flag', { cloudflare: { env: { CF_PAGES: '1' } } }],
    ['a Pages commit variable', { cloudflare: { env: { CF_PAGES_COMMIT_SHA: 'abc' } } }],
  ])('uses the contents API on Cloudflare (%s) and never asks for metadata blobs', async (_how, ctx) => {
    const asked = network({ [HEAD_ZIP]: missing, ...contentsApi(wholeRepo) });

    expect(await servedPaths(ctx)).toEqual(keptSorted);
    expect(asked.filter((u) => u.includes('/contents/.git/') || u.endsWith('/contents/.git'))).toEqual([]);
  });

  it('switches to a branch archive on Cloudflare when the API is rate limited', async () => {
    network({
      [HEAD_ZIP]: missing,
      [API_BASE]: () => new Response(null, { status: 429 }),
      [branchZip('main')]: serveZip(await packed(wholeRepo)),
    });

    expect(await servedPaths({ cloudflare: { env: { CF_PAGES_URL: 'https://kit.pages.dev' } } })).toEqual(keptSorted);
  });

  it('derives each name from the last path segment', async () => {
    network({ [HEAD_ZIP]: serveZip(await packed(wholeRepo)) });

    const body = await (await hitRoute()).json();
    expect(body).toEqual(expect.arrayContaining(projectFiles.map(withName)));
  });

  it('filters metadata for any set of .git-prefixed names', async () => {
    const tail = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,8}$/);

    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(tail, { minLength: 1, maxLength: 5 }), async (tails) => {
        const keep = tails.map((t) => ({ path: `.git${t}`, content: t }));
        const drop = tails.map((t) => ({ path: `.git/${t}`, content: t }));
        network({ [HEAD_ZIP]: serveZip(await packed([...drop, ...keep])) });

        expect(await servedPaths()).toEqual(keep.map((e) => e.path).sort());
      }),
      { numRuns: 25 },
    );
  });
});

describe('buildStarter (getTemplates)', () => {
  const ROUTE_URL = `/api/github-template?repo=${encodeURIComponent(SLUG)}`;

  const offer = (payload: Entry[] | Response) =>
    network({ [ROUTE_URL]: () => (payload instanceof Response ? payload : Response.json(payload.map(withName))) });

  const importedIn = (text: string) => [...text.matchAll(/filePath="([^"]+)"/g)].map((m) => m[1]);

  it('gives null for an unknown starter name and fetches nothing', async () => {
    const asked = offer(wholeRepo);

    expect(await buildStarter('No Such Kit')).toBeNull();
    expect(asked).toEqual([]);
  });

  it('imports .git-like project files with their contents and leaves out metadata', async () => {
    offer(wholeRepo);

    const kit = (await buildStarter(KIT))!;
    const order = projectFiles.map((e) => e.path);

    expect(importedIn(kit.assistantMessage)).toEqual(order);
    projectFiles.forEach((e) => expect(kit.assistantMessage).toContain(e.content));
    expect(kit.files.map((f) => f.path)).toEqual(order);
  });

  it('keeps exactly the .git-prefixed names for any generated set', async () => {
    const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/);

    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(label, { minLength: 1, maxLength: 5 }), async (labels) => {
        offer(
          labels.flatMap((l) => [
            { path: `.git${l}`, content: l },
            { path: `.git/${l}`, content: l },
          ]),
        );

        const kit = (await buildStarter(KIT))!;
        expect(importedIn(kit.assistantMessage)).toEqual(labels.map((l) => `.git${l}`));
      }),
    );
  });

  it('keeps the starter config folder out of the import and hands its guide over', async () => {
    offer([...projectFiles, { path: '.devr/prompt', content: 'Prefer the shared button component.' }]);

    const kit = (await buildStarter(KIT))!;

    expect(importedIn(kit.assistantMessage)).not.toContain('.devr/prompt');
    expect(kit.userMessage).toContain(`<starter_guide name="${KIT}">`);
    expect(kit.userMessage).toContain('Prefer the shared button component.');
  });

  it('marks files matched by the starter ignore list read-only while still importing them', async () => {
    offer([...projectFiles, { path: '.devr/ignore', content: '.github/**\n' }]);

    const kit = (await buildStarter(KIT))!;

    expect(importedIn(kit.assistantMessage)).toContain('.github/workflows/ci.yml');
    expect(kit.userMessage).toContain('read-only');
    expect(kit.userMessage).toContain('- .github/workflows/ci.yml');
    expect(kit.userMessage).not.toContain('- package.json');
  });

  it('titles the import artifact with the given title', async () => {
    offer(projectFiles);

    expect((await buildStarter(KIT, 'Pet sitter'))!.assistantMessage).toContain('title="Pet sitter"');
  });

  it('adds a setup artifact for a starter with a package.json', async () => {
    offer(projectFiles);

    expect((await buildStarter(KIT))!.setupMessage).toContain('id="project-setup"');
  });

  it('throws a clear error for a starter with no files', async () => {
    offer([]);

    await expect(buildStarter(KIT)).rejects.toThrow('did not contain any files');
  });

  it('passes on the status of a failed route response', async () => {
    offer(new Response(null, { status: 502 }));

    await expect(buildStarter(KIT)).rejects.toThrow('502');
  });
});
