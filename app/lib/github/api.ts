/*
 * The GitHub REST API, called straight from the browser with the person's own
 * token. Devr's server never sees the token and never lends its own.
 */

const API = 'https://api.github.com';

export interface GitHubUser {
  html_url: string;
  avatar_url: string;
  login: string;

  /** Null when the person has not filled it in. */
  name: string | null;
}

export interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  owner: { login: string };
  private: boolean;
  description: string | null;
  html_url: string;
  clone_url: string;
  default_branch: string;
  language: string | null;
  pushed_at: string | null;
  archived: boolean;
}

export interface GitHubBranch {
  name: string;
  protected: boolean;
}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GitHubError';
  }
}

function explain(status: number, detail: string): string {
  switch (status) {
    case 401:
      return 'GitHub did not accept this token. It may be wrong, expired or revoked.';
    case 403:
      return detail.toLowerCase().includes('rate limit')
        ? 'GitHub is limiting requests from this token. Try again in a few minutes.'
        : 'This token is not allowed to do that. Give it the "repo" scope (or Contents: read and write).';
    case 404:
      return 'GitHub could not find that repository, or this token cannot see it.';
    case 409:
      return 'The repository is empty or changed while saving. Try again.';
    case 422:
      return detail || 'GitHub rejected the request.';
    default:
      return detail || `GitHub answered with an error (${status}).`;
  }
}

export async function github<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers({
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  });
  headers.set('Authorization', `Bearer ${token}`);

  if (init.body) {
    headers.set('Content-Type', 'application/json');
  }

  // Caller headers win over the defaults above.
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));

  const url = path.startsWith('http') ? path : `${API}${path}`;

  const response = await fetch(url, { ...init, headers }).catch(() => {
    throw new GitHubError(0, 'Could not reach GitHub. Check your connection and try again.');
  });

  if (!response.ok) {
    type Failure = { message?: string; errors?: Array<{ message?: string }> };

    const failure = (await response.json().catch(() => ({}))) as Failure;
    const parts = [failure.message, ...(failure.errors ?? []).map((item) => item.message)];
    throw new GitHubError(response.status, explain(response.status, parts.filter(Boolean).join(': ')));
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

/** Sends `payload` as JSON with the given method (POST unless told otherwise). */
function send<T>(token: string, path: string, payload: unknown, method = 'POST') {
  return github<T>(token, path, { method, body: JSON.stringify(payload) });
}

export function getViewer(token: string) {
  return github<GitHubUser>(token, '/user');
}

/** The repositories the person can push to or read, most recently pushed first. */
export async function listRepositories(token: string, limit = 300): Promise<GitHubRepo[]> {
  const repos: GitHubRepo[] = [];

  for (let page = 1; repos.length < limit; page++) {
    const batch = await github<GitHubRepo[]>(
      token,
      `/user/repos?sort=pushed&per_page=100&page=${page}&affiliation=owner,collaborator,organization_member`,
    );
    repos.push(...batch);

    if (batch.length < 100) {
      break;
    }
  }

  return repos.slice(0, limit);
}

export function listBranches(token: string, fullName: string) {
  return github<GitHubBranch[]>(token, `/repos/${fullName}/branches?per_page=100`);
}

export function findRepositories(repos: GitHubRepo[], query: string): GitHubRepo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);

  if (!words.length) {
    return repos;
  }

  return repos.filter((repo) => {
    const text = `${repo.full_name} ${repo.description ?? ''} ${repo.language ?? ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** A valid repository name from a project title: "My CRM!" → "my-crm". */
export function repositoryName(title: string): string {
  const name = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 100);

  return name || 'devr-project';
}

export interface PushFile {
  content: string;
  encoding: 'utf-8' | 'base64';
}

export interface PushRequest {
  name: string;
  private: boolean;
  description?: string;
  message: string;
  files: Record<string, PushFile>;
}

export interface PushResult {
  repo: GitHubRepo;
  created: boolean;
  commitUrl: string;
}

async function inBatches<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];

  for (let start = 0; start < items.length; start += size) {
    results.push(...(await Promise.all(items.slice(start, start + size).map(run))));
  }

  return results;
}

/**
 * Saves the files as one new commit on the repository's default branch,
 * creating the repository first if the person has none by that name. The
 * commit holds exactly these files, so the repository mirrors the project.
 */
export async function pushProject(
  token: string,
  request: PushRequest,
  onProgress: (step: string) => void = () => undefined,
): Promise<PushResult> {
  const paths = Object.keys(request.files).sort();

  if (!paths.length) {
    throw new GitHubError(0, 'There are no files to save yet.');
  }

  onProgress('Checking your account');

  const { repo, created } = await openOrCreateRepository(token, request, onProgress);
  const api = `/repos/${repo.full_name}/git`;
  const branchRef = `heads/${repo.default_branch}`;
  const parent = await github<{ object: { sha: string } }>(token, `${api}/ref/${branchRef}`);

  let done = 0;
  onProgress(`Uploading files (0 of ${paths.length})`);

  const entries = await inBatches(paths, 8, async (path) => {
    const { content, encoding } = request.files[path];
    const { sha } = await send<{ sha: string }>(token, `${api}/blobs`, { content, encoding });

    done += 1;
    onProgress(`Uploading files (${done} of ${paths.length})`);

    return { path, mode: '100644', type: 'blob', sha };
  });

  onProgress('Saving the commit');

  const snapshot = await send<{ sha: string }>(token, `${api}/trees`, { tree: entries });

  const commit = await send<{ sha: string; html_url: string }>(token, `${api}/commits`, {
    message: request.message,
    tree: snapshot.sha,
    parents: [parent.object.sha],
  });

  await send(token, `${api}/refs/${branchRef}`, { sha: commit.sha }, 'PATCH');

  return { repo, created, commitUrl: commit.html_url };
}

/** The person's repository called `request.name`; made on the spot (with a first commit) when missing. */
async function openOrCreateRepository(
  token: string,
  request: PushRequest,
  onProgress: (step: string) => void,
): Promise<{ repo: GitHubRepo; created: boolean }> {
  const viewer = await getViewer(token);

  try {
    return { repo: await github<GitHubRepo>(token, `/repos/${viewer.login}/${request.name}`), created: false };
  } catch (error) {
    const missing = error instanceof GitHubError && error.status === 404;

    if (!missing) {
      throw error;
    }
  }

  onProgress('Creating the repository');

  // auto_init gives the new repository a first commit, so ours has a parent.
  const repo = await send<GitHubRepo>(token, '/user/repos', {
    name: request.name,
    private: request.private,
    description: request.description,
    auto_init: true,
  });

  return { repo, created: true };
}
