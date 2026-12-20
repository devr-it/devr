import { InfraError, refuseRedirect } from './errors.ts';
import { consoleLogger, readJson, toBase64, type HttpTransport, type InfraLogger } from './http.ts';

/*
 * GitHub, through its REST API: one repository per published app, with `main`
 * (what is live) and `dev` (every finished build turn). Uses fetch and Web
 * Crypto only, so it runs in the Studio (workerd) and in the worker (Node).
 *
 * Authentication is an interface: today a workspace access token (fine-grained
 * or classic), later a GitHub App installation token. A GitHub App only needs a
 * `GitHubAuth` whose token() signs an RS256 JWT with crypto.subtle and trades
 * it for a short-lived installation token; nothing else here changes.
 */

export const GITHUB_API = 'https://api.github.com';
export const DEFAULT_GITHUB_ORG = 'devr-it';

export interface GitHubAuth {
  readonly kind: 'token' | 'app';

  /** A token for the next request. App installations refresh it before it expires. */
  token(): Promise<string>;
}

export function tokenAuth(token: string): GitHubAuth {
  if (!token) {
    throw new InfraError('configuration', 'GitHub is not connected. An admin can add it in Workspace keys.');
  }

  return { kind: 'token', token: async () => token };
}

export interface RepoInfo {
  owner: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  defaultBranch: string;
  description: string | null;
  archived: boolean;

  /** Whether the token may write to it (null when GitHub didn't say). */
  canPush: boolean | null;
}

export interface CommitFile {
  path: string;
  content: string;
  encoding: 'utf-8' | 'base64';
}

export interface CommitResult {
  sha: string;
  changed: boolean;
}

export interface GitHubOptions {
  auth: GitHubAuth;
  transport?: HttpTransport;
  logger?: InfraLogger;
  apiBase?: string;
  timeoutMs?: number;
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;

function check(owner: string, repo?: string) {
  if (!NAME.test(owner) || (repo !== undefined && !NAME.test(repo))) {
    throw new InfraError('invalid', 'The code repository name is not valid.');
  }
}

export class GitHubClient {
  readonly #auth: GitHubAuth;
  readonly #transport: HttpTransport;
  readonly #logger: InfraLogger;
  readonly #base: string;
  readonly #timeoutMs: number;

  constructor(options: GitHubOptions) {
    this.#auth = options.auth;
    this.#transport = options.transport ?? ((input, init) => fetch(input, init));
    this.#logger = options.logger ?? consoleLogger;
    this.#base = (options.apiBase ?? GITHUB_API).replace(/\/+$/, '');
    this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  /**
   * Performs the HTTP call with the token, GitHub's API headers and a timeout.
   * A transport failure (network, timeout) becomes a retryable InfraError.
   * Redirects are never followed: Workers only take 'follow' or 'manual'
   * ('error' throws before sending), so 'manual' hands the 3xx back to us and
   * refuseRedirect rejects it, keeping the token from reaching another host.
   */
  async #send(method: string, path: string, payload?: unknown, logFailure = true): Promise<Response> {
    const token = await this.#auth.token();

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'devr-studio',
    };

    const init: RequestInit = { method, redirect: 'manual', signal: AbortSignal.timeout(this.#timeoutMs), headers };

    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(payload);
    }

    let reply: Response;

    try {
      reply = await this.#transport(this.#base + path, init);
    } catch {
      if (logFailure) {
        this.#logger.warn('GitHub request did not complete', { method, route: routeOf(path) });
      }

      throw new InfraError('temporary', 'GitHub did not answer in time.', { retryable: true });
    }

    refuseRedirect(reply, 'GitHub');

    return reply;
  }

  /** Sends one request; returns { status, body } for 2xx and the statuses the caller expects, throws otherwise. */
  async #request(
    method: string,
    path: string,
    body?: unknown,
    expect: number[] = [],
  ): Promise<{ status: number; body: Record<string, unknown> | null }> {
    const reply = await this.#send(method, path, body);
    const json = await readJson(reply, 20_000_000).catch(() => null);
    const parsed = json !== null && typeof json === 'object' ? (json as Record<string, unknown>) : null;
    const status = reply.status;

    if (reply.ok || expect.includes(status)) {
      return { status, body: parsed };
    }

    // Only the route shape and status are logged; tokens, bodies and GitHub's own text never are.
    this.#logger.error('GitHub request rejected', { method, route: routeOf(path), httpStatus: status });

    throw rejection(status, reply.headers.get('x-ratelimit-remaining') === '0');
  }

  /* ---------- account ---------- */

  /** The account the token belongs to, and its classic scopes (null for fine-grained tokens). */
  async whoAmI(): Promise<{ login: string; scopes: string[] | null }> {
    const reply = await this.#send('GET', '/user', undefined, false);

    if (reply.status === 401) {
      throw new InfraError('configuration', 'GitHub didn’t accept this token. Copy it again, or create a new one.');
    }

    if (!reply.ok) {
      throw new InfraError('provider', 'GitHub could not check the token right now. Try again in a minute.');
    }

    const account = (await readJson(reply).catch(() => null)) as { login?: unknown } | null;
    const login = typeof account?.login === 'string' ? account.login : '';

    if (!login) {
      throw new InfraError('provider', 'GitHub sent an unexpected answer.');
    }

    // Classic tokens list their scopes in this header; fine-grained tokens send none.
    const scopeHeader = reply.headers.get('x-oauth-scopes');
    const scopes = scopeHeader === null ? null : scopeHeader.split(',').flatMap((item) => item.trim() || []);

    return { login, scopes };
  }

  /** True when the organization exists and the token can see it. */
  async orgExists(org: string): Promise<boolean> {
    check(org);

    const { status } = await this.#request('GET', `/orgs/${org}`, undefined, [404]);

    return status !== 404;
  }

  /* ---------- repositories ---------- */

  async getRepo(owner: string, repo: string): Promise<RepoInfo | null> {
    check(owner, repo);

    const { status, body } = await this.#request('GET', `/repos/${owner}/${repo}`, undefined, [404]);

    return status === 404 || !body ? null : parseRepo(body);
  }

  /**
   * Creates a private repository with a first commit on main (the git data API
   * needs one). `ownerKind: 'user'` creates it on the token owner's account.
   */
  async createRepo(
    owner: string,
    repo: string,
    options: { description: string; ownerKind?: 'org' | 'user'; private?: boolean },
  ): Promise<RepoInfo> {
    check(owner, repo);

    const path = options.ownerKind === 'user' ? '/user/repos' : `/orgs/${owner}/repos`;

    const { status, body } = await this.#request(
      'POST',
      path,
      {
        name: repo,
        description: options.description.slice(0, 350),
        private: options.private ?? true,
        auto_init: true,
        has_wiki: false,
        has_projects: false,
      },
      [422],
    );

    if (status === 422 || !body) {
      throw new InfraError('conflict', `A code repository named “${repo}” already exists in ${owner}.`);
    }

    return parseRepo(body);
  }

  async archiveRepo(owner: string, repo: string): Promise<void> {
    check(owner, repo);
    await this.#request('PATCH', `/repos/${owner}/${repo}`, { archived: true });
  }

  /** Moves a repository to another account or organization (GitHub finishes it shortly after answering). */
  async transferRepo(owner: string, repo: string, newOwner: string): Promise<void> {
    check(owner, repo);
    check(newOwner, repo);
    await this.#request('POST', `/repos/${owner}/${repo}/transfer`, { new_owner: newOwner }, [202]);
  }

  /* ---------- branches ---------- */

  async branchSha(owner: string, repo: string, branch: string): Promise<string | null> {
    check(owner, repo);

    const { status, body } = await this.#request(
      'GET',
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
      undefined,
      [404, 409],
    );

    if (status !== 200 || !body) {
      return null;
    }

    return sha((body.object as Record<string, unknown> | undefined)?.sha);
  }

  async createBranch(owner: string, repo: string, branch: string, fromSha: string): Promise<void> {
    check(owner, repo);
    await this.#request('POST', `/repos/${owner}/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: fromSha });
  }

  /** The tree sha of a commit. */
  async #commitTree(owner: string, repo: string, commitSha: string): Promise<string> {
    const { body } = await this.#request('GET', `/repos/${owner}/${repo}/git/commits/${commitSha}`);

    return sha((body?.tree as Record<string, unknown> | undefined)?.sha);
  }

  async #createCommit(owner: string, repo: string, message: string, tree: string, parents: string[]): Promise<string> {
    const { body } = await this.#request('POST', `/repos/${owner}/${repo}/git/commits`, { message, tree, parents });

    return sha(body?.sha);
  }

  /** Moves a branch forward. A concurrent change makes this fail instead of overwriting it. */
  async #moveBranch(owner: string, repo: string, branch: string, commitSha: string) {
    const { status } = await this.#request(
      'PATCH',
      `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
      { sha: commitSha, force: false },
      [422],
    );

    if (status === 422) {
      throw new InfraError('temporary', 'The code changed while Devr was saving. It will try again.', {
        retryable: true,
      });
    }
  }

  /**
   * Makes `branch` contain exactly these files (blobs → tree → commit → ref).
   * Files not listed are removed. Nothing is committed when nothing changed.
   */
  async commitFiles(
    owner: string,
    repo: string,
    branch: string,
    files: CommitFile[],
    message: string,
  ): Promise<CommitResult> {
    check(owner, repo);

    const head = await this.branchSha(owner, repo, branch);

    if (!head) {
      throw new InfraError('not_found', `The ${branch} branch is missing from the code repository.`);
    }

    const tree: Record<string, unknown>[] = [];

    for (const file of files) {
      if (file.encoding === 'utf-8') {
        // Text goes inline in the tree: one request instead of one per file.
        tree.push({ path: file.path, mode: '100644', type: 'blob', content: file.content });
        continue;
      }

      const { body } = await this.#request('POST', `/repos/${owner}/${repo}/git/blobs`, {
        content: file.content,
        encoding: 'base64',
      });
      tree.push({ path: file.path, mode: '100644', type: 'blob', sha: sha(body?.sha) });
    }

    const { body: treeBody } = await this.#request('POST', `/repos/${owner}/${repo}/git/trees`, { tree });
    const treeSha = sha(treeBody?.sha);

    if ((await this.#commitTree(owner, repo, head)) === treeSha) {
      return { sha: head, changed: false };
    }

    const commit = await this.#createCommit(owner, repo, message, treeSha, [head]);
    await this.#moveBranch(owner, repo, branch, commit);

    return { sha: commit, changed: true };
  }

  /** Makes sure `branch` exists, starting it from the repository's default branch. Returns its head. */
  async ensureBranch(owner: string, repo: string, branch: string, defaultBranch: string): Promise<string> {
    const head = await this.branchSha(owner, repo, branch);

    if (head) {
      return head;
    }

    const base = await this.branchSha(owner, repo, defaultBranch);

    if (!base) {
      throw new InfraError(
        'configuration',
        `The repository ${owner}/${repo} is empty. Add a first file (for example a README) on GitHub, then publish again.`,
      );
    }

    await this.createBranch(owner, repo, branch, base);

    return base;
  }

  /**
   * Makes `folder` on `branch` contain exactly these files, leaving everything
   * outside the folder as it is (other apps in a shared repository). Nothing is
   * committed when nothing changed.
   */
  async commitFolder(
    owner: string,
    repo: string,
    branch: string,
    folder: string,
    files: CommitFile[],
    message: string,
  ): Promise<CommitResult> {
    check(owner, repo);

    const prefix = folder.replace(/^\/+|\/+$/g, '');

    if (!prefix) {
      return this.commitFiles(owner, repo, branch, files, message);
    }

    const head = await this.branchSha(owner, repo, branch);

    if (!head) {
      throw new InfraError('not_found', `The ${branch} branch is missing from the code repository.`);
    }

    const baseTree = await this.#commitTree(owner, repo, head);
    const { body: listing } = await this.#request('GET', `/repos/${owner}/${repo}/git/trees/${baseTree}?recursive=1`);
    const existing = Array.isArray(listing?.tree) ? (listing.tree as Record<string, unknown>[]) : [];
    const incoming = new Set(files.map((file) => `${prefix}/${file.path}`));
    const tree: Record<string, unknown>[] = [];

    // Files that were in the folder but are gone now are removed.
    for (const entry of existing) {
      const path = typeof entry.path === 'string' ? entry.path : '';

      if (entry.type === 'blob' && path.startsWith(`${prefix}/`) && !incoming.has(path)) {
        tree.push({ path, mode: '100644', type: 'blob', sha: null });
      }
    }

    for (const file of files) {
      const path = `${prefix}/${file.path}`;

      if (file.encoding === 'utf-8') {
        tree.push({ path, mode: '100644', type: 'blob', content: file.content });
        continue;
      }

      const { body } = await this.#request('POST', `/repos/${owner}/${repo}/git/blobs`, {
        content: file.content,
        encoding: 'base64',
      });
      tree.push({ path, mode: '100644', type: 'blob', sha: sha(body?.sha) });
    }

    const { body: treeBody } = await this.#request('POST', `/repos/${owner}/${repo}/git/trees`, {
      base_tree: baseTree,
      tree,
    });

    const treeSha = sha(treeBody?.sha);

    if (treeSha === baseTree) {
      return { sha: head, changed: false };
    }

    const commit = await this.#createCommit(owner, repo, message, treeSha, [head]);
    await this.#moveBranch(owner, repo, branch, commit);

    return { sha: commit, changed: true };
  }

  /**
   * Publishes `from` onto `to` (dev → main): a merge commit whose content is
   * exactly `from`'s. It never conflicts, so main always receives what was
   * built and tested on dev, even after a roll back on main.
   */
  async promote(owner: string, repo: string, from: string, to: string, message: string): Promise<CommitResult> {
    check(owner, repo);

    const source = await this.branchSha(owner, repo, from);
    const target = await this.branchSha(owner, repo, to);

    if (!source || !target) {
      throw new InfraError('not_found', 'A branch is missing from the code repository.');
    }

    const sourceTree = await this.#commitTree(owner, repo, source);

    if (source === target || (await this.#commitTree(owner, repo, target)) === sourceTree) {
      return { sha: target, changed: false };
    }

    const commit = await this.#createCommit(owner, repo, message, sourceTree, [target, source]);
    await this.#moveBranch(owner, repo, to, commit);

    return { sha: commit, changed: true };
  }

  /** Puts `branch` back to the content of an earlier commit, as a new commit (history is kept). */
  async revertTo(
    owner: string,
    repo: string,
    branch: string,
    commitSha: string,
    message: string,
  ): Promise<CommitResult> {
    check(owner, repo);

    if (!/^[0-9a-f]{40}$/.test(commitSha)) {
      throw new InfraError('invalid', 'That version can’t be found.');
    }

    const head = await this.branchSha(owner, repo, branch);

    if (!head) {
      throw new InfraError('not_found', `The ${branch} branch is missing from the code repository.`);
    }

    const targetTree = await this.#commitTree(owner, repo, commitSha);

    if ((await this.#commitTree(owner, repo, head)) === targetTree) {
      return { sha: head, changed: false };
    }

    const commit = await this.#createCommit(owner, repo, message, targetTree, [head]);
    await this.#moveBranch(owner, repo, branch, commit);

    return { sha: commit, changed: true };
  }
}

/** The InfraError for a GitHub status the caller did not expect. */
function rejection(status: number, rateLimited: boolean): InfraError {
  switch (true) {
    case status === 401:
      return new InfraError('configuration', 'GitHub did not accept the saved token. An admin can update it.');
    case status === 403 && rateLimited:
      return new InfraError('temporary', 'GitHub asked Devr to slow down. It will try again shortly.', {
        retryable: true,
      });
    case status === 403:
      return new InfraError(
        'configuration',
        'The GitHub token is not allowed to do this. An admin can check its access.',
      );
    case status === 404:
      return new InfraError('not_found', 'GitHub could not find the code repository.');
    case status === 429 || status >= 500:
      return new InfraError('temporary', 'GitHub is busy right now. Devr will try again.', { retryable: true });
    default:
      return new InfraError('provider', 'GitHub could not complete the request.');
  }
}

function routeOf(path: string): string {
  return path.replace(/\/repos\/[^/]+\/[^/]+/, '/repos/:owner/:repo').replace(/\/[0-9a-f]{40}/g, '/:sha');
}

function sha(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) {
    throw new InfraError('provider', 'GitHub sent an unexpected answer.');
  }

  return value;
}

function parseRepo(body: Record<string, unknown>): RepoInfo {
  const owner = body.owner as Record<string, unknown> | undefined;
  const name = typeof body.name === 'string' ? body.name : '';
  const login = typeof owner?.login === 'string' ? owner.login : '';

  if (!name || !login) {
    throw new InfraError('provider', 'GitHub sent an unexpected answer.');
  }

  return {
    owner: login,
    name,
    fullName: `${login}/${name}`,
    htmlUrl: typeof body.html_url === 'string' ? body.html_url : `https://github.com/${login}/${name}`,
    defaultBranch: typeof body.default_branch === 'string' ? body.default_branch : 'main',
    description: typeof body.description === 'string' ? body.description : null,
    archived: body.archived === true,
    canPush:
      body.permissions && typeof body.permissions === 'object'
        ? (body.permissions as Record<string, unknown>).push === true
        : null,
  };
}

/* ---------- project files → commit files ---------- */

export const COMMIT_LIMITS = { maxFiles: 3000, maxFileBytes: 5 * 1024 * 1024, maxTotalBytes: 60 * 1024 * 1024 };

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.cache', '.next', '.turbo', '.vite', 'coverage']);

/** Keep secrets out of repositories: .env files never leave Devr (the example file is fine). */
function skipped(path: string): boolean {
  const parts = path.split('/');
  const name = parts.at(-1) ?? '';

  if (parts.some((part) => SKIP_DIRS.has(part))) {
    return true;
  }

  return /^\.env(\..*)?$/.test(name) && name !== '.env.example';
}

/**
 * The files of a Studio snapshot ({ files: { "/home/project/src/App.tsx": { type, content, isBinary } } })
 * as commit files with clean relative paths.
 */
export function commitFilesFromSnapshot(snapshot: unknown, workDir = '/home/project'): CommitFile[] {
  const files = (snapshot as { files?: Record<string, unknown> } | null)?.files;

  if (!files || typeof files !== 'object') {
    throw new InfraError('not_found', 'This project has no saved files yet. Build something first, then publish.');
  }

  const prefix = `${workDir.replace(/\/+$/, '')}/`;
  const result: CommitFile[] = [];

  let total = 0;

  for (const [rawPath, entry] of Object.entries(files)) {
    const dirent = entry as { type?: string; content?: unknown; isBinary?: boolean } | undefined;

    if (!dirent || dirent.type !== 'file' || typeof dirent.content !== 'string') {
      continue;
    }

    const path = (rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) : rawPath.replace(/^\/+/, '')).trim();

    if (!path || path.split('/').some((part) => !part || part === '.' || part === '..') || skipped(path)) {
      continue;
    }

    if (dirent.isBinary && !dirent.content) {
      continue;
    }

    const bytes = dirent.isBinary
      ? Math.floor((dirent.content.length * 3) / 4)
      : new TextEncoder().encode(dirent.content).length;

    if (bytes > COMMIT_LIMITS.maxFileBytes) {
      continue;
    }

    total += bytes;
    result.push({ path, content: dirent.content, encoding: dirent.isBinary ? 'base64' : 'utf-8' });
  }

  if (result.length === 0) {
    throw new InfraError('not_found', 'This project has no files to publish yet.');
  }

  if (result.length > COMMIT_LIMITS.maxFiles || total > COMMIT_LIMITS.maxTotalBytes) {
    throw new InfraError('limit', 'This project is too large to publish. Remove large files and try again.');
  }

  return result.sort((a, b) => a.path.localeCompare(b.path));
}

/** Base64 helper re-exported for callers that build binary commit files. */
export { toBase64 };
