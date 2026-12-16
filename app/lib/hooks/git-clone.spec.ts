import { describe, expect, it, vi } from 'vitest';
import {
  basicAuthorization,
  CLONE_MESSAGES,
  cloneWithRetry,
  describeCloneError,
  GitAuthError,
  hostOf,
  splitRepoUrl,
} from './git-clone';

describe('splitRepoUrl', () => {
  it('separates the branch after # from the URL', () => {
    expect(splitRepoUrl('https://github.com/o/r.git#feature/x')).toEqual({
      url: 'https://github.com/o/r.git',
      ref: 'feature/x',
    });
  });

  it('leaves the ref out when there is none or it is empty', () => {
    expect(splitRepoUrl('  https://github.com/o/r  ')).toEqual({ url: 'https://github.com/o/r' });
    expect(splitRepoUrl('https://github.com/o/r#')).toEqual({ url: 'https://github.com/o/r', ref: undefined });
  });
});

describe('basicAuthorization', () => {
  it('encodes user:password as base64', () => {
    expect(basicAuthorization({ username: 'x-access-token', password: 'ghp_abc' })).toBe(
      `Basic ${Buffer.from('x-access-token:ghp_abc').toString('base64')}`,
    );
  });

  it('handles non-ASCII characters as UTF-8', () => {
    expect(basicAuthorization({ username: 'ü', password: 'ß' })).toBe(
      `Basic ${Buffer.from('ü:ß', 'utf8').toString('base64')}`,
    );
  });
});

describe('hostOf', () => {
  it('returns the host, or the input when it is not a URL', () => {
    expect(hostOf('https://github.com:443/o/r.git')).toBe('github.com');
    expect(hostOf('not a url')).toBe('not a url');
  });
});

describe('describeCloneError', () => {
  const httpError = (statusCode: number) =>
    Object.assign(new Error(`HTTP Error: ${statusCode}`), { code: 'HttpError', data: { statusCode } });

  it('keeps the host of an authentication failure', () => {
    const failure = describeCloneError(new GitAuthError('github.com'));

    expect(failure.kind).toBe('auth');
    expect(failure.message).toContain('github.com');
  });

  it('treats a cancelled auth prompt and 401/403 as needing access', () => {
    expect(describeCloneError(Object.assign(new Error('cancelled'), { code: 'UserCanceledError' })).kind).toBe(
      'unauthorized',
    );
    expect(describeCloneError(httpError(401))).toEqual({ kind: 'unauthorized', message: CLONE_MESSAGES.unauthorized });
    expect(describeCloneError(httpError(403)).kind).toBe('unauthorized');
  });

  it('recognises a missing repository', () => {
    expect(describeCloneError(httpError(404))).toEqual({ kind: 'not-found', message: CLONE_MESSAGES.notFound });
  });

  it('recognises network failures', () => {
    for (const message of ['getaddrinfo ENOTFOUND x', 'ETIMEDOUT', 'TypeError: Failed to fetch']) {
      expect(describeCloneError(new Error(message)).kind).toBe('network');
    }
  });

  it('passes anything else through with its message', () => {
    expect(describeCloneError(new Error('boom'))).toEqual({
      kind: 'other',
      message: 'Failed to clone the repository: boom',
    });
  });
});

describe('cloneWithRetry', () => {
  const wait = vi.fn(async () => undefined);

  it('retries network failures with a growing pause, then succeeds', async () => {
    wait.mockClear();

    const attempt = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValue('done');

    await expect(cloneWithRetry(attempt, { wait })).resolves.toBe('done');
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[1], [2]]);
  });

  it('gives up after the allowed retries', async () => {
    const attempt = vi.fn(async () => {
      throw new Error('ETIMEDOUT');
    });

    await expect(cloneWithRetry(attempt, { retries: 3, wait })).rejects.toThrow('ETIMEDOUT');
    expect(attempt).toHaveBeenCalledTimes(4);
  });

  it('does not retry other failures', async () => {
    const attempt = vi.fn(async () => {
      throw new GitAuthError('github.com');
    });

    await expect(cloneWithRetry(attempt, { wait })).rejects.toBeInstanceOf(GitAuthError);
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});
