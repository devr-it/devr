import { describe, expect, it } from 'vitest';
import { action as resendAction } from './api.signup.resend';
import { action, loader } from './signup';
import { loader as verifyLoader } from './verify-email.$token';
import { checkCredits } from '~/lib/.server/chat/ai-access';

/* Community has no signup: every signup address answers 404 (docs/organizations.md). */

const community = { DATABASE_URL: 'postgres://localhost/none', TEAM_SECRET_KEY: 'k'.repeat(64) };
const context = { cloudflare: { env: community } } as never;

async function status(run: () => Promise<unknown>): Promise<number> {
  try {
    const result = await run();
    return result instanceof Response ? result.status : 200;
  } catch (thrown) {
    return thrown instanceof Response ? thrown.status : 500;
  }
}

describe('signup in Community', () => {
  it('answers 404 for the page, the form, verification links and resend', async () => {
    const get = new Request('http://localhost/signup');

    const post = new Request('http://localhost/signup', {
      method: 'POST',
      body: new URLSearchParams({ email: 'a@example.test' }),
    });

    expect(await status(() => loader({ request: get, context, params: {} } as never))).toBe(404);
    expect(await status(() => action({ request: post, context, params: {} } as never))).toBe(404);
    expect(
      await status(() =>
        verifyLoader({
          request: new Request('http://localhost/verify-email/abc'),
          context,
          params: { token: 'abc' },
        } as never),
      ),
    ).toBe(404);
    expect(
      await status(() =>
        resendAction({
          request: new Request('http://localhost/api/signup/resend', { method: 'POST' }),
          context,
          params: {},
        } as never),
      ),
    ).toBe(404);
  });
});

describe('building before the email is confirmed', () => {
  it('is refused, with a way forward', async () => {
    const gate = await checkCredits({
      teamEnv: community,
      teamUser: { id: 'u', email: 'a@example.test', name: 'A', role: 'owner', emailUnverified: true },
    });

    expect(gate.refusal).toMatchObject({ status: 403, code: 'email_unverified' });
    expect(gate.refusal?.message).toMatch(/Send a new link/);
  });
});
