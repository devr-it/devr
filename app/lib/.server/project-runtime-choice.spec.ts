import { describe, expect, it } from 'vitest';
import { pageNeedsIsolation, projectRuntimeChoice } from './project-runtime-choice';
import { inBrowserProblem } from '~/lib/project-runtime/availability';
import { loader } from '~/routes/api.store';

const RUNNER = { SANDBOX_RUNNER_URL: 'https://runner.example.com', SANDBOX_RUNNER_SECRET: 's'.repeat(32) };
const TEAM = { DATABASE_URL: 'postgres://localhost/devr' };

const storeStatus = async (env: object) => {
  const response = await loader({ context: { cloudflare: { env } } } as never);
  return (await response.json()) as { teamMode: boolean; sandboxes: boolean };
};

describe('where projects run', () => {
  it('uses sandboxes only with a runner and team storage', () => {
    expect(projectRuntimeChoice({ ...RUNNER, ...TEAM })).toBe('sandboxes');
    expect(projectRuntimeChoice(TEAM)).toBe('in-browser');
    expect(projectRuntimeChoice(RUNNER)).toBe('in-browser');
    expect(projectRuntimeChoice({ ...TEAM, ...RUNNER, SANDBOX_RUNNER_SECRET: 'short' })).toBe('in-browser');
    expect(projectRuntimeChoice(undefined)).toBe('in-browser');
  });

  it.each([{}, TEAM, RUNNER, { ...RUNNER, ...TEAM }])(
    'the page headers and what the browser is told agree (%o)',
    async (env) => {
      expect((await storeStatus(env)).sandboxes).toBe(!pageNeedsIsolation(env, '/'));
    },
  );

  it('keeps the opener on the pages the “Sign in with Devr” popup goes through', () => {
    for (const path of ['/app-signin', '/login', '/auth/google', '/auth/github/callback']) {
      expect(pageNeedsIsolation({}, path), path).toBe(false);
    }

    for (const path of ['/', '/chat/abc', '/app-signin-other', '/loginx', '/settings']) {
      expect(pageNeedsIsolation({}, path), path).toBe(true);
    }
  });
});

describe('the in-browser runtime', () => {
  it('starts only on an isolated page, and says why not', () => {
    expect(inBrowserProblem({ isSecureContext: true, crossOriginIsolated: true })).toBeNull();
    expect(inBrowserProblem({ isSecureContext: false, crossOriginIsolated: false })).toBe('insecure');
    expect(inBrowserProblem({ isSecureContext: true, crossOriginIsolated: false })).toBe('not-isolated');
  });
});
