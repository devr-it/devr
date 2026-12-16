/*
 * The star count of Devr's repository, for the landing page's GitHub
 * button. Fetched on the server (no visitor talks to GitHub), cached for an
 * hour (ten minutes after a failure), and never in the way: a slow or
 * unreachable GitHub means the button shows without a number.
 */

const OK_TTL_MS = 60 * 60 * 1000;
const FAIL_TTL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 2500;

let cached: { repo: string; stars: number | null; expires: number } | null = null;
let inflight: Promise<number | null> | null = null;

/** "owner/name" from a GitHub URL, or null. */
export function repoPath(url: string): string | null {
  const match = url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return match ? `${match[1]}/${match[2]}` : null;
}

export function formatStars(stars: number): string {
  if (stars < 1000) {
    return String(stars);
  }

  const thousands = stars / 1000;

  return `${thousands >= 10 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/, '')}k`;
}

export async function githubStars(
  repoUrl: string,
  options: { fetcher?: typeof fetch; token?: string; now?: number } = {},
): Promise<number | null> {
  const repo = repoPath(repoUrl);
  const now = options.now ?? Date.now();

  if (!repo) {
    return null;
  }

  if (cached && cached.repo === repo && cached.expires > now) {
    return cached.stars;
  }

  if (inflight) {
    return inflight;
  }

  const fetcher = options.fetcher ?? fetch;

  inflight = (async () => {
    let stars: number | null = null;

    try {
      const response = await fetcher(`https://api.github.com/repos/${repo}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'devr-landing',
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (response.ok) {
        const data = (await response.json()) as { stargazers_count?: unknown };
        stars = typeof data.stargazers_count === 'number' ? data.stargazers_count : null;
      }
    } catch {
      // Offline, rate-limited or slow: show the button without a count.
    }

    cached = { repo, stars, expires: now + (stars === null ? FAIL_TTL_MS : OK_TTL_MS) };

    return stars;
  })().finally(() => {
    inflight = null;
  });

  return inflight;
}

/** Tests only. */
export function resetGithubStarsCache() {
  cached = null;
  inflight = null;
}
