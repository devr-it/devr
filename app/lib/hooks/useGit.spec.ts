import * as rtl from '@testing-library/react';
import * as fc from 'fast-check';
import { it, beforeEach, describe, vi, expect } from 'vitest';
import * as hookModule from './useGit';

interface GitCloneArgs {
  url: string;
  ref?: string;
  dir: string;
  depth?: number;
  singleBranch?: boolean;
  corsProxy: string;
  headers: Record<string, string>;
  fs: { promises: { writeFile(path: string, data: string | Uint8Array, opts?: unknown): Promise<void> } };
  onAuth(url: string): unknown;
  onAuthFailure(url: string): unknown;
}

type Creds = { username: string; password: string };

const ROOT = '/workspace/app';

const doubles = vi.hoisted(() => {
  const workdir = '/workspace/app';
  return {
    gitClone: vi.fn<(args: GitCloneArgs) => Promise<void>>(),
    lookupCreds: vi.fn<(url: string) => Creds | null>(),
    errorToast: vi.fn(),
    used: vi.fn(),
    runtime: Promise.resolve({ workdir, fs: { writeFile: vi.fn(() => Promise.resolve()) } }),
  };
});

vi.mock('isomorphic-git', () => ({ default: { clone: doubles.gitClone } }));
vi.mock('isomorphic-git/http/web', () => ({ default: { request: 'fake-http' } }));
vi.mock('react-toastify', () => ({ toast: { error: doubles.errorToast } }));
vi.mock('~/lib/github/connection', () => ({ gitCredentialsFor: doubles.lookupCreds }));
vi.mock('~/lib/project-runtime/workspace-usage', () => ({ markWorkspaceUsed: doubles.used }));
vi.mock('~/lib/project-runtime', () => ({ projectRuntime: doubles.runtime }));

const immediateRetry = { wait: () => Promise.resolve() };

async function startedHook() {
  const mounted = rtl.renderHook(() => hookModule.useGit(immediateRetry));
  await rtl.waitFor(() => expect(mounted.result.current.ready).toBe(true));

  return mounted.result;
}

beforeEach(() => {
  doubles.gitClone.mockReset().mockResolvedValue(undefined);
  doubles.lookupCreds.mockReset().mockReturnValue(null);
  doubles.errorToast.mockClear();
});

it('splits a #ref suffix off the URL and passes it as the ref', async () => {
  const hook = await startedHook();
  const word = fc.stringMatching(/^[a-z][a-z0-9_]{0,12}$/);

  const refArb = fc.option(
    fc.array(word, { minLength: 1, maxLength: 3 }).map((bits) => bits.join('/')),
    { nil: undefined },
  );

  await fc.assert(
    fc.asyncProperty(word, word, refArb, async (org, name, ref) => {
      doubles.gitClone.mockClear();

      const plain = `https://git.test/${org}/${name}.git`;
      await hook.current.gitClone(ref ? `${plain}#${ref}` : plain);

      expect(doubles.gitClone).toHaveBeenCalledTimes(1);
      expect(doubles.gitClone.mock.calls[0][0]).toMatchObject({ url: plain, ref });
    }),
    {
      examples: [
        ['acme', 'site', 'release/v2'],
        ['acme', 'site', undefined],
      ],
    },
  );
});

describe('cloning through the hook', () => {
  it('does a shallow single-branch clone via the proxy and returns the written files', async () => {
    doubles.gitClone.mockImplementation(async (args) => {
      await args.fs.promises.writeFile(`${ROOT}/LICENSE`, 'MIT', { encoding: 'utf8' });
    });

    const hook = await startedHook();
    const out = await hook.current.gitClone('https://git.test/team/tool.git');
    const args = doubles.gitClone.mock.calls[0][0];

    expect(args.dir).toBe(ROOT);
    expect(args.corsProxy).toBe('/api/git-proxy');
    expect(args.depth).toBe(1);
    expect(args.singleBranch).toBe(true);
    expect(args.headers).toEqual({ 'User-Agent': 'Devr' });
    expect(out).toEqual({ workdir: ROOT, data: { LICENSE: { data: 'MIT', encoding: 'utf8' } } });
    expect(doubles.used).toHaveBeenCalled();
  });

  it('adds basic auth for known hosts, answers onAuth with credentials, and cancels for unknown hosts', async () => {
    const creds: Creds = { username: 'oauth2', password: 'secret-77' };
    doubles.lookupCreds.mockImplementation((target) => (target.startsWith('https://github.com/') ? creds : null));

    const hook = await startedHook();
    await hook.current.gitClone('https://github.com/team/app.git');

    const args = doubles.gitClone.mock.calls[0][0];
    const expectedHeader = 'Basic ' + btoa('oauth2:secret-77');

    expect(args.headers.Authorization).toBe(expectedHeader);
    expect(args.onAuth('https://github.com/team/app.git')).toEqual(creds);
    expect(args.onAuth('https://codeberg.org/team/app.git')).toEqual({ cancel: true });
  });

  it('turns an auth failure into a single error toast naming the host, with no retry', async () => {
    doubles.gitClone.mockImplementation(async (args) => {
      args.onAuthFailure('https://github.com/team/secret.git');
    });

    const hook = await startedHook();

    await expect(hook.current.gitClone('https://github.com/team/secret.git')).rejects.toThrow(
      /Authentication failed for github\.com/,
    );
    expect(doubles.gitClone).toHaveBeenCalledTimes(1);
    expect(doubles.errorToast).toHaveBeenCalledTimes(1);
  });

  it('retries after a network error and discards files written by the failed attempt', async () => {
    doubles.gitClone
      .mockImplementationOnce(async (args) => {
        await args.fs.promises.writeFile(`${ROOT}/half.bin`, 'h');
        throw new Error('Failed to fetch');
      })
      .mockImplementationOnce(async (args) => {
        await args.fs.promises.writeFile(`${ROOT}/whole.txt`, 'w');
      });

    const hook = await startedHook();
    const out = await hook.current.gitClone('https://git.test/team/flaky.git');

    expect(doubles.gitClone).toHaveBeenCalledTimes(2);
    expect(Object.keys(out.data)).toEqual(['whole.txt']);
    expect(doubles.errorToast).not.toHaveBeenCalled();
  });

  it('reports a 404 as a missing repository once and does not retry', async () => {
    const notFound = Object.assign(new Error('HTTP Error: 404 Not Found'), { data: { statusCode: 404 } });
    doubles.gitClone.mockRejectedValue(notFound);

    const hook = await startedHook();

    await expect(hook.current.gitClone('https://git.test/team/gone.git')).rejects.toThrow(/Repository not found/);
    expect(doubles.gitClone).toHaveBeenCalledTimes(1);
    expect(doubles.errorToast).toHaveBeenCalledTimes(1);
    expect(String(doubles.errorToast.mock.calls[0][0])).toContain('Repository not found');
  });
});
