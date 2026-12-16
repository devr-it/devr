import { bundledTemplateFiles, type StarterFile } from '~/lib/.server/starter-templates';
import {
  decodeBase64,
  isGitMetadata,
  readAsText,
  starterFile,
  unpackTemplateArchive,
  withinTemplateSizeLimit,
} from '~/lib/.server/template-archive';
import { STARTER_TEMPLATES } from '~/utils/constants';

/*
 * GET /api/github-template?repo=<owner/name>
 *
 * A starter's files as JSON ({ name, path, content }[]). Starters that ship
 * with Devr come from memory; the rest come from GitHub, trying the cheapest
 * source first (one codeload archive) before the REST API.
 *
 * The server's GitHub token may see private repositories, so the only
 * repositories ever fetched are the ones listed as starters.
 */

const REST = 'https://api.github.com';
const ARCHIVES = 'https://codeload.github.com';
const REST_MEDIA_TYPE = 'application/vnd.github.v3+json';

/** How many files the REST fallback asks for at once, and how long it waits between rounds. */
const ROUND_SIZE = 10;
const ROUND_GAP_MS = 100;

const ALLOWED = new Set(STARTER_TEMPLATES.map((starter) => starter.githubRepo));

/** GitHub said "too many requests"; the caller can still try a plain branch archive. */
class Throttled extends Error {
  constructor(repo: string) {
    super(`GitHub API rate limit exceeded while fetching ${repo}. Set GITHUB_TOKEN to raise the limit.`);
  }
}

interface Platform {
  env?: Record<string, string | undefined>;
  ctx?: { waitUntil?: unknown };
}

const platformOf = (context: unknown) => (context as { cloudflare?: Platform } | undefined)?.cloudflare;

/** Typed loosely on purpose: tests and the dev server both call it with partial contexts. */
export async function loader({ request, context }: { request: Request; context?: unknown }) {
  const repo = new URL(request.url).searchParams.get('repo');

  if (!repo) {
    return Response.json({ error: 'Repository name is required' }, { status: 400 });
  }

  if (!ALLOWED.has(repo)) {
    return Response.json({ error: 'Unknown starter template' }, { status: 404 });
  }

  try {
    const files = (await bundledTemplateFiles(repo)) ?? (await fromGitHub(repo, platformOf(context)));
    return Response.json(files.filter((file) => !isGitMetadata(file.path)));
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    console.error(`Could not load starter template ${repo}: ${details}`);

    return Response.json({ error: 'Failed to fetch template files', details }, { status: 500 });
  }
}

/** The server's GitHub token, from the platform first and the process environment after. */
function serverToken(platform: Platform | undefined): string | undefined {
  const candidates = [platform?.env?.GITHUB_TOKEN, process.env.GITHUB_TOKEN, process.env.VITE_GITHUB_ACCESS_TOKEN];
  return candidates.find(Boolean) || undefined;
}

/*
 * Cloudflare Workers and Pages pass an execution context with waitUntil; old
 * Pages deployments are also recognised by their CF_PAGES* variables.
 */
function isCloudflare(platform: Platform | undefined): boolean {
  if (typeof platform?.ctx?.waitUntil === 'function') {
    return true;
  }

  const vars = platform?.env ?? {};

  return ['CF_PAGES', 'CF_PAGES_URL', 'CF_PAGES_COMMIT_SHA'].some((name) => Boolean(vars[name]));
}

async function fromGitHub(repo: string, platform: Platform | undefined): Promise<StarterFile[]> {
  const quick = await headArchive(repo);

  if (quick) {
    return quick;
  }

  const token = serverToken(platform);

  if (!isCloudflare(platform)) {
    return releaseZip(repo, token);
  }

  return fileByFile(repo, token).catch((error: unknown) => {
    if (error instanceof Throttled) {
      return branchArchive(repo);
    }

    throw error;
  });
}

/**
 * Fetch from GitHub with the server token when there is one. Every starter is
 * public, so if GitHub turns the token down the request is simply sent again
 * without it.
 */
async function callGitHub(url: string, token: string | undefined, accept?: string): Promise<Response> {
  const base: Record<string, string> = { 'User-Agent': 'devr-app', ...(accept ? { Accept: accept } : {}) };

  if (token) {
    const signed = await fetch(url, { headers: new Headers({ ...base, Authorization: `Bearer ${token}` }) });

    if (signed.status !== 401) {
      return signed;
    }
  }

  return fetch(url, { headers: new Headers(base) });
}

/** The default branch in one public download; null on any problem so the slower routes can run. */
async function headArchive(repo: string): Promise<StarterFile[] | null> {
  try {
    const download = await fetch(`${ARCHIVES}/${repo}/zip/HEAD`);
    const files = download.ok ? await unpackTemplateArchive(await download.arrayBuffer()) : [];

    return files.length ? files : null;
  } catch (error) {
    console.warn(`Starter archive for ${repo} unavailable, trying GitHub:`, error);
    return null;
  }
}

/** The archive of `main`, or of `master` when there is no `main`. */
async function branchArchive(repo: string): Promise<StarterFile[]> {
  const branches = ['main', 'master'];

  for (const name of branches) {
    const download = await fetch(`${ARCHIVES}/${repo}/zip/refs/heads/${name}`);

    if (download.ok) {
      return unpackTemplateArchive(await download.arrayBuffer());
    }

    if (download.status !== 404) {
      throw new Error(`Failed to fetch ${name} branch archive: ${download.status}`);
    }
  }

  throw new Error(`No ${branches.join(' or ')} branch archive found for ${repo}`);
}

/** Off Cloudflare: the newest release's zipball, falling back to a branch archive without one. */
async function releaseZip(repo: string, token: string | undefined): Promise<StarterFile[]> {
  const latest = await callGitHub(`${REST}/repos/${repo}/releases/latest`, token, REST_MEDIA_TYPE);

  if ([403, 404].includes(latest.status)) {
    return branchArchive(repo);
  }

  if (!latest.ok) {
    throw new Error(`GitHub API error: ${latest.status} - ${latest.statusText}`);
  }

  const release = (await latest.json()) as { zipball_url: string };
  const zip = await callGitHub(release.zipball_url, token);

  if (!zip.ok) {
    throw new Error(`Failed to fetch release zipball: ${zip.status}`);
  }

  return unpackTemplateArchive(await zip.arrayBuffer());
}

interface TreeItem {
  path: string;
  type: string;
  size?: number;
}

/** Last resort on Cloudflare: list the default branch's tree, then fetch each file in small rounds. */
async function fileByFile(repo: string, token: string | undefined): Promise<StarterFile[]> {
  const about = await callGitHub(`${REST}/repos/${repo}`, token, REST_MEDIA_TYPE);

  if (about.status === 403 || about.status === 429) {
    throw new Throttled(repo);
  }

  if (!about.ok) {
    throw new Error(`Repository not found (HTTP ${about.status}): ${repo}`);
  }

  const { default_branch: branch } = (await about.json()) as { default_branch: string };
  const listing = await callGitHub(`${REST}/repos/${repo}/git/trees/${branch}?recursive=1`, token, REST_MEDIA_TYPE);

  if (!listing.ok) {
    throw new Error(`Failed to fetch repository tree: ${listing.status}`);
  }

  const items = ((await listing.json()) as { tree: TreeItem[] }).tree;

  const paths = items
    .filter((item) => item.type === 'blob' && !isGitMetadata(item.path))
    .filter((item) => withinTemplateSizeLimit(item.path, item.size ?? 0))
    .map((item) => item.path);

  const collected: StarterFile[] = [];

  for (let offset = 0; offset < paths.length; offset += ROUND_SIZE) {
    if (offset) {
      await new Promise((wake) => setTimeout(wake, ROUND_GAP_MS));
    }

    const round = await Promise.all(paths.slice(offset, offset + ROUND_SIZE).map((path) => oneFile(repo, path, token)));
    collected.push(...round.filter((file): file is StarterFile => file !== null));
  }

  return collected;
}

/** One file through the contents API; a file that cannot be read is left out, not fatal. */
async function oneFile(repo: string, path: string, token: string | undefined): Promise<StarterFile | null> {
  try {
    const answer = await callGitHub(`${REST}/repos/${repo}/contents/${path}`, token, REST_MEDIA_TYPE);

    if (!answer.ok) {
      console.warn(`Skipping ${path}: HTTP ${answer.status}`);
      return null;
    }

    const body = (await answer.json()) as { content: string };
    const text = readAsText(decodeBase64(body.content));

    return text === null ? null : starterFile(path, text);
  } catch (error) {
    console.warn(`Skipping ${path}:`, error);
    return null;
  }
}
