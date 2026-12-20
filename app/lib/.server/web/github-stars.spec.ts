import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatStars, githubStars, repoPath, resetGithubStarsCache } from './github-stars';

const REPO = 'https://github.com/devr-it/devr';

describe('GitHub star count', () => {
  beforeEach(() => resetGithubStarsCache());

  it('reads the count once and serves it from the cache', async () => {
    const fetcher = vi.fn(async () => Response.json({ stargazers_count: 1234 }));

    expect(await githubStars(REPO, { fetcher, now: 0 })).toBe(1234);
    expect(await githubStars(REPO, { fetcher, now: 30 * 60 * 1000 })).toBe(1234);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]).toEqual([
      'https://api.github.com/repos/devr-it/devr',
      expect.objectContaining({ headers: expect.objectContaining({ 'User-Agent': 'devr-landing' }) }),
    ]);

    // An hour later it asks again.
    await githubStars(REPO, { fetcher, now: 61 * 60 * 1000 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('shows no count when GitHub is unreachable or says no, and tries again later', async () => {
    const offline = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });

    expect(await githubStars(REPO, { fetcher: offline, now: 0 })).toBeNull();
    expect(await githubStars(REPO, { fetcher: offline, now: 60_000 })).toBeNull();
    expect(offline).toHaveBeenCalledTimes(1);

    const limited = vi.fn(async () => new Response('rate limited', { status: 403 }));
    expect(await githubStars(REPO, { fetcher: limited, now: 11 * 60 * 1000 })).toBeNull();
    expect(limited).toHaveBeenCalledTimes(1);
  });

  it('formats and parses', () => {
    expect(formatStars(999)).toBe('999');
    expect(formatStars(1000)).toBe('1k');
    expect(formatStars(1540)).toBe('1.5k');
    expect(formatStars(23_400)).toBe('23k');
    expect(repoPath(REPO)).toBe('devr-it/devr');
    expect(repoPath('https://example.com/a/b')).toBeNull();
  });
});
