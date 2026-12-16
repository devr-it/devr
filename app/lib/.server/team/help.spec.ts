import { describe, expect, it } from 'vitest';
import {
  cleanErrorMessage,
  describeFailedRequest,
  KEEP_ERRORS,
  noteServerError,
  pendingServerErrors,
} from './error-log';
import { aiProviders, appHostProbeUrl, checkAppHost, describeWorker, helpReport } from './help';

describe('Help checks', () => {
  it('probes the internal app host address first', () => {
    expect(
      appHostProbeUrl({ APP_HOST_URL: 'http://localhost:8080', APP_HOST_INTERNAL_URL: 'http://apphost:8080/' }),
    ).toBe('http://apphost:8080');
    expect(appHostProbeUrl({ APP_HOST_URL: 'https://apps.example.com' })).toBe('https://apps.example.com');
    expect(appHostProbeUrl({})).toBeNull();
  });

  it('reports the app host as working, failing or unreachable', async () => {
    const env = { DATABASE_URL: 'postgres://x', APP_HOST_URL: 'http://apphost:8080' };
    const urls: string[] = [];

    const ok = await checkAppHost(env, async (url) => {
      urls.push(url);
      return new Response('ok');
    });
    expect(ok.status).toBe('ok');
    expect(urls).toEqual(['http://apphost:8080/healthz']);

    expect((await checkAppHost(env, async () => new Response('', { status: 503 }))).status).toBe('problem');
    expect(
      (
        await checkAppHost(env, async () => {
          throw new TypeError('fetch failed');
        })
      ).status,
    ).toBe('problem');
    expect((await checkAppHost({ DATABASE_URL: 'postgres://x' })).status).toBe('problem');
    expect((await checkAppHost({})).status).toBe('off');
  });

  it('reads the worker heartbeat', () => {
    const now = Date.parse('2026-12-15T10:00:00Z');

    expect(describeWorker(new Date(now - 30_000), false, now).status).toBe('ok');
    expect(describeWorker(new Date(now - 10 * 60_000), false, now).status).toBe('off');
    expect(describeWorker(null, true, now).status).toBe('problem');
    expect(describeWorker(new Date(now - 10 * 60_000), true, now).detail).toContain('10 min ago');
  });

  it('says which AI services have a key, never the key', () => {
    const providers = aiProviders({ ANTHROPIC_API_KEY: 'sk-ant-api03-realvaluehere123456' }, true);
    const anthropic = providers.find((item) => item.name.startsWith('Anthropic'));

    expect(anthropic).toEqual({ name: 'Anthropic (Claude)', configured: true, source: 'environment' });
    expect(providers.find((item) => item.name === 'OpenRouter')?.configured).toBe(false);
    expect(JSON.stringify(providers)).not.toContain('realvalue');
    expect(aiProviders({}, false).every((item) => item.source === undefined)).toBe(true);
  });

  it('works in single-person mode without a database', async () => {
    const report = await helpReport({}, { isAdmin: true });

    expect(report.teamMode).toBe(false);
    expect(report.isAdmin).toBe(false);
    expect(report.checks.map((check) => check.status)).toEqual(['off', 'off', 'off']);
    expect(report.recentErrors).toBeNull();
    expect(report.hosting).toBeNull();
    expect(report.version).toBeTruthy();
  });
});

describe('recent errors ring', () => {
  it('redacts, shortens and keeps only the newest', () => {
    for (let index = 0; index < KEEP_ERRORS + 5; index++) {
      noteServerError('server', `failure ${index} with Bearer abcdefghijklmnop1234`);
    }

    const pending = pendingServerErrors();
    expect(pending).toHaveLength(KEEP_ERRORS);
    expect(pending[0].message).toContain('failure 5');
    expect(pending.every((item) => !item.message.includes('abcdefghijklmnop1234'))).toBe(true);
    expect(cleanErrorMessage('x'.repeat(900)).length).toBeLessThanOrEqual(501);
  });

  it('leaves query strings out of failed requests', () => {
    expect(describeFailedRequest(new Request('http://localhost/api/chat?token=abc'), 502)).toBe(
      'GET /api/chat answered 502',
    );
  });
});
