import type { LoaderFunctionArgs } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cloudHealth,
  cloudReadiness,
  PLATFORM_AI_KEY_NAMES,
  platformAiMissingError,
  resetCloudWarning,
  stripeEnvNames,
  warnIfCloudMisconfigured,
} from './cloud-readiness';
import { transportKind } from './email/transport';
import { mergeWorkspaceKeys } from './team/workspace-keys';
import { loader as health } from '~/routes/api.health';

interface ReadinessScript {
  PLATFORM_AI_KEY_NAMES: string[];
  stripeNames(env: Record<string, unknown>): { mode: string; secretKey: string; webhookSecret: string };
  report(env: Record<string, unknown>): { lines: string[]; ready: boolean };
  emailTransport(env: Record<string, unknown>): string;
}

// The shell check lives outside app/ (scripts/), so it is loaded by its file address.
const script = (await import(
  /* @vite-ignore */ new URL('../../../scripts/cloud-readiness.mjs', import.meta.url).href
)) as ReadinessScript;

/*
 * Devr Cloud readiness: which platform AI key and Stripe settings are set,
 * reported by name or as booleans only, and nothing at all in Community.
 */

const READY = {
  DEVR_EDITION: 'cloud',
  OPEN_ROUTER_API_KEY: 'sk-or-platform-secret',
  STRIPE_SECRET_KEY: 'sk_live_secret_value',
  STRIPE_WEBHOOK_SECRET: 'whsec_secret_value',
};

beforeEach(() => {
  // The machine running the tests may have its own AI keys set.
  for (const name of PLATFORM_AI_KEY_NAMES) {
    vi.stubEnv(name, '');
  }

  resetCloudWarning();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('cloudReadiness', () => {
  it('is ready with one platform AI key and the Stripe secret key and webhook secret', () => {
    expect(cloudReadiness(READY)).toEqual({ aiKeys: true, stripe: true, webhook: true, ready: true, missing: [] });
  });

  it('names what is missing for the active Stripe mode', () => {
    expect(cloudReadiness({ DEVR_EDITION: 'cloud', DEVR_STRIPE_MODE: 'test', STRIPE_SECRET_KEY: 'x' })).toEqual({
      aiKeys: false,
      stripe: false,
      webhook: false,
      ready: false,
      missing: [
        'An AI key: ANTHROPIC_API_KEY, OPEN_ROUTER_API_KEY, OPENAI_API_KEY (at least one)',
        'STRIPE_TEST_SECRET_KEY',
        'STRIPE_TEST_WEBHOOK_SECRET',
      ],
    });
    expect(stripeEnvNames({}).secretKey).toBe('STRIPE_SECRET_KEY');
    expect(stripeEnvNames({ DEVR_STRIPE_MODE: 'TEST' }).webhookSecret).toBe('STRIPE_TEST_WEBHOOK_SECRET');
  });

  it('counts a platform key from the process environment', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-process');

    const { OPEN_ROUTER_API_KEY: _key, ...env } = READY;
    expect(cloudReadiness(env).aiKeys).toBe(true);
  });

  it('never counts an AI key saved on the Workspace keys page, nor a placeholder', () => {
    const { OPEN_ROUTER_API_KEY: _key, ...env } = READY;

    // Cloud never merges saved AI keys; even a name marked as filled from a saved key does not count.
    const merged = mergeWorkspaceKeys(
      { ...env, DEVR_EDITION: 'community' },
      { ANTHROPIC_API_KEY: 'sk-ant-saved-1234' },
    );
    expect(cloudReadiness(merged).aiKeys).toBe(false);
    expect(cloudReadiness({ ...env, OPENAI_API_KEY: 'your_openai_api_key_here' }).aiKeys).toBe(false);
  });
});

describe('platformAiMissingError', () => {
  it('is a 503 with a clear message and code when anything is missing', () => {
    const { STRIPE_WEBHOOK_SECRET: _secret, ...env } = READY;
    const error = platformAiMissingError(env);

    expect(error?.status).toBe(503);
    expect(error?.body).toMatchObject({ code: 'platform_ai_missing', isRetryable: false, statusCode: 503 });
    expect(error?.message).toMatch(/^Devr's AI isn't configured yet\./);
    expect(error?.message).not.toContain('STRIPE');
  });

  it('is null when everything is set', () => {
    expect(platformAiMissingError(READY)).toBeNull();
  });
});

describe('the startup warning', () => {
  it('logs once, naming what is missing and never a value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const env = { DEVR_EDITION: 'cloud', STRIPE_SECRET_KEY: 'sk_live_secret_value' };

    warnIfCloudMisconfigured(env);
    warnIfCloudMisconfigured(env);

    const lines = [...warn.mock.calls, ...log.mock.calls].map((call) => call.join(' '));
    const relevant = lines.filter((line) => line.includes('DEVR_EDITION is cloud'));

    expect(relevant).toHaveLength(1);
    expect(relevant[0]).toContain('OPEN_ROUTER_API_KEY');
    expect(relevant[0]).toContain('STRIPE_WEBHOOK_SECRET');
    expect(relevant[0]).not.toContain('STRIPE_SECRET_KEY;');
    expect(lines.join('\n')).not.toContain('sk_live_secret_value');
  });

  it('stays quiet when Cloud is ready and in Community', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    warnIfCloudMisconfigured(READY);
    resetCloudWarning();
    warnIfCloudMisconfigured({});

    expect([...warn.mock.calls, ...log.mock.calls].flat().join(' ')).not.toContain('DEVR_EDITION is cloud');
  });
});

describe('/api/health', () => {
  const get = async (env: Record<string, unknown>) => {
    const response = await health({
      request: new Request('http://localhost/api/health'),
      context: { cloudflare: { env } },
    } as unknown as LoaderFunctionArgs);

    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  it('stays 200 in a misconfigured Cloud, with booleans only', async () => {
    const { status, body } = await get({ DEVR_EDITION: 'cloud', STRIPE_SECRET_KEY: 'sk_live_secret_value' });

    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'healthy', cloud: { aiKeys: false, stripe: true, webhook: false } });
    expect(JSON.stringify(body)).not.toContain('sk_live');
  });

  it('reports a ready Cloud', async () => {
    expect((await get(READY)).body.cloud).toEqual({ aiKeys: true, stripe: true, webhook: true });
  });

  it('says whether email is configured, in both editions, without the network', async () => {
    expect((await get({})).body.email).toBe(false);
    expect((await get({ SMTP_USER: 'noreply@example.com', SMTP_PASSWORD: 'app-password' })).body.email).toBe(true);
    expect((await get({ ...READY, RESEND_API_KEY: 're_test' })).body.email).toBe(true);
    expect(
      JSON.stringify((await get({ SMTP_USER: 'a@example.com', SMTP_PASSWORD: 'app-password' })).body),
    ).not.toContain('app-password');
  });

  it('has no cloud object in Community', async () => {
    const { status, body } = await get({});

    expect(status).toBe(200);
    expect(body).not.toHaveProperty('cloud');
    expect(cloudHealth({ ANTHROPIC_API_KEY: 'x' })).toBeNull();
  });
});

describe('scripts/cloud-readiness.mjs', () => {
  it('checks the same names as the server', () => {
    expect(script.PLATFORM_AI_KEY_NAMES).toEqual([...PLATFORM_AI_KEY_NAMES]);

    for (const env of [{}, { DEVR_STRIPE_MODE: 'test' }]) {
      const names = stripeEnvNames(env);
      expect(script.stripeNames(env)).toEqual({
        mode: names.mode,
        secretKey: names.secretKey,
        webhookSecret: names.webhookSecret,
      });
    }
  });

  it('reports email the same way the server chooses a transport', () => {
    const cases: Record<string, unknown>[] = [
      {},
      { SMTP_USER: 'noreply@example.com', SMTP_PASSWORD: 'x' },
      { SMTP_USER: 'noreply@example.com' },
      { SMTP_HOST: 'localhost' },
      { RESEND_API_KEY: 're_x' },
      { RESEND_API_KEY: 'your_key_here' },
    ];

    for (const env of cases) {
      expect(script.emailTransport(env)).toBe(transportKind(env));
    }

    expect(script.report({}).lines.join('\n')).toContain('email: not configured');
    expect(script.report({ SMTP_USER: 'a@example.com', SMTP_PASSWORD: 'secret-pass' }).lines.join('\n')).toMatch(
      /email: configured \(SMTP\)/,
    );
    expect(script.report({ SMTP_USER: 'a@example.com', SMTP_PASSWORD: 'secret-pass' }).lines.join('\n')).not.toContain(
      'secret-pass',
    );
  });

  it('prints present or missing by name, never a value', () => {
    const { lines, ready } = script.report({ ...READY, OPEN_ROUTER_API_KEY: '' });
    const text = lines.join('\n');

    expect(ready).toBe(false);
    expect(text).toContain('OPEN_ROUTER_API_KEY: missing');
    expect(text).toContain('STRIPE_SECRET_KEY: present');
    expect(text).toContain('STRIPE_WEBHOOK_SECRET: present');
    expect(text).not.toContain('secret_value');
    expect(script.report(READY).ready).toBe(true);
  });
});
