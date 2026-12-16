import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

/*
 * Community, the default edition, never touches billing: no credit checks, no
 * charges, no billing routes, and the Cloud module (and with it Stripe) is
 * never even loaded. Code outside app/cloud/ reaches Cloud only through the
 * @devr/cloud alias, which has a Community stand-in, so the public tree builds
 * without app/cloud/.
 */

const { cloudLoaded, stripeConstructed } = vi.hoisted(() => ({
  cloudLoaded: vi.fn(),
  stripeConstructed: vi.fn(),
}));

vi.mock('stripe', () => ({
  default: class {
    constructor() {
      stripeConstructed();
    }
  },
}));

vi.mock('@devr/cloud/.server/edition', async (importOriginal) => {
  cloudLoaded();
  return importOriginal();
});

vi.mock('~/lib/security', () => ({ withSecurity: <T>(handler: T) => handler }));

const { COMMUNITY_EDITION, editionName } = await import('~/lib/edition');
const { getEdition } = await import('~/lib/.server/edition');
const { billingRoute } = await import('~/lib/.server/billing-route');
const { platformApi, platformPage } = await import('~/lib/.server/platform-route');

const root = fileURLToPath(new URL('../../', import.meta.url));

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('editions', () => {
  it('is Community unless DEVR_EDITION is cloud', () => {
    expect(editionName({})).toBe('community');
    expect(editionName(undefined)).toBe('community');
    expect(editionName({ DEVR_EDITION: 'community' })).toBe('community');
    expect(editionName({ DEVR_EDITION: 'enterprise' })).toBe('community');
    expect(editionName({ DEVR_EDITION: ' Cloud ' })).toBe('cloud');
  });

  it('in Community allows every call, charges nothing and has no billing routes, without loading Cloud or Stripe', async () => {
    // Even with live Stripe keys present, nothing happens until DEVR_EDITION=cloud.
    const env = {
      DATABASE_URL: 'postgres://unused',
      STRIPE_SECRET_KEY: 'rk_live_present_but_unused',
      STRIPE_WEBHOOK_SECRET: 'whsec_present_but_unused',
    };

    const edition = await getEdition(env);

    expect(edition).toBe(COMMUNITY_EDITION);
    expect(edition.platformKeysOnly).toBe(false);
    expect(await edition.checkCredits(env, { id: 'u1', role: 'member' })).toEqual({
      allowed: true,
      remainingMicro: null,
    });
    await edition.chargeUsage(env, [{ userId: 'u1', costUsd: 10, task: 'build' }]);
    expect(edition.creditsFor(env, 10)).toBe(0);

    const context = { cloudflare: { env }, teamUser: { id: 'u1', email: 'o@example.com', name: 'O', role: 'owner' } };

    const routes = [
      ['summary', 'GET'],
      ['checkout', 'POST'],
      ['portal', 'POST'],
      ['webhook', 'POST'],
    ] as const;

    for (const [route, method] of routes) {
      const request = new Request(`http://localhost/api/billing/${route}`, {
        method,
        headers: { 'Stripe-Signature': 't=1,v1=abc' },
        ...(method === 'POST' ? { body: '{}' } : {}),
      });

      const response = await billingRoute(route, { request, context } as unknown as ActionFunctionArgs &
        LoaderFunctionArgs);

      expect(response.status).toBe(404);
    }

    expect(cloudLoaded).not.toHaveBeenCalled();
    expect(stripeConstructed).not.toHaveBeenCalled();
  });

  it('in Community has no operator dashboard: page and API answer 404 even for a listed operator', async () => {
    const env = {
      DATABASE_URL: 'postgres://unused',
      STRIPE_SECRET_KEY: 'rk_live_present_but_unused',
      DEVR_OPERATOR_EMAILS: 'ops@example.com',
    };

    const context = {
      cloudflare: { env },
      teamUser: { id: 'u1', email: 'ops@example.com', name: 'Ops', role: 'owner' },
    };

    expect(
      (
        await COMMUNITY_EDITION.handlePlatform('page', {
          request: new Request('http://localhost/operator'),
          env,
          user: null,
        })
      ).status,
    ).toBe(404);

    for (const [action, method] of [
      ['overview', 'GET'],
      ['payments', 'GET'],
      ['ledger', 'GET'],
      ['usage', 'GET'],
      ['grant', 'POST'],
      ['refund', 'POST'],
      ['note', 'POST'],
    ] as const) {
      const request = new Request(`http://localhost/api/operator/${action}`, {
        method,
        headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
        ...(method === 'POST' ? { body: '{"amountUsd":"5","reason":"test"}' } : {}),
      });

      const response = await platformApi({ request, context, params: { action } } as unknown as ActionFunctionArgs &
        LoaderFunctionArgs);

      expect(response.status).toBe(404);
    }

    const page = await platformPage('page', {
      request: new Request('http://localhost/operator'),
      context,
      params: {},
    } as unknown as LoaderFunctionArgs).catch((error: unknown) => error);

    expect(page).toMatchObject({ init: { status: 404 } });
    expect(cloudLoaded).not.toHaveBeenCalled();
    expect(stripeConstructed).not.toHaveBeenCalled();
  });

  it('keeps Cloud code behind the @devr/cloud alias, with a stand-in for each entry point', () => {
    const outside = filesUnder(join(root, 'app')).filter((file) => !relative(root, file).startsWith('app/cloud/'));

    // Tests may reach into app/cloud/ directly; product code may not.
    const direct = outside.filter(
      (file) => !/\.spec\.tsx?$/.test(file) && /from '~\/cloud\//.test(readFileSync(file, 'utf8')),
    );

    expect(direct.map((file) => relative(root, file))).toEqual([]);

    const aliased = new Set(
      outside.flatMap((file) =>
        [...readFileSync(file, 'utf8').matchAll(/'@devr\/cloud\/([^']+)'/g)].map((match) => match[1]),
      ),
    );

    expect(aliased.size).toBeGreaterThan(0);

    for (const entry of aliased) {
      const standIn = ['.ts', '.tsx'].some((ext) => {
        try {
          return statSync(join(root, 'app/lib/cloud-absent', `${entry}${ext}`)).isFile();
        } catch {
          return false;
        }
      });

      expect(standIn, `app/lib/cloud-absent/${entry} is missing`).toBe(true);
    }
  });
});
