import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deriveAppKey, verifyAppKey } from './app-key';
import { testConnectionService } from './config';
import { NangoProvider } from './nango';
import { ConnectionError, type Transport } from './provider';

interface Call {
  url: URL;
  init: RequestInit;
}

function fakeNango(handler: (call: Call) => Response) {
  const calls: Call[] = [];

  const transport: Transport = async (url, init) => {
    const call = { url: new URL(url), init };
    calls.push(call);

    return handler(call);
  };

  return { calls, transport };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const provider = (transport: Transport) =>
  new NangoProvider({ serverUrl: 'http://nango:3003/', secretKey: 'secret', transport });

describe('NangoProvider', () => {
  it('refuses to start without an address and key', () => {
    expect(() => new NangoProvider({ serverUrl: '', secretKey: '' })).toThrow(ConnectionError);
  });

  it('creates connect sessions tagged with the owner, for one integration and its scopes', async () => {
    const nango = fakeNango(() =>
      json(201, { data: { token: 'tok', expires_at: '2030-01-01', connect_link: 'http://localhost:3009/?t=1' } }),
    );

    const session = await provider(nango.transport).createConnectSession({
      owner: 'app-a:user-x',
      appId: 'app-a',
      integration: 'google-sheet',
      scopes: ['scope.read', 'scope.write'],
      person: { email: 'x@example.com' },
    });

    expect(session).toEqual({ connectLink: 'http://localhost:3009/?t=1', token: 'tok', expiresAt: '2030-01-01' });

    const [call] = nango.calls;
    expect(call.url.href).toBe('http://nango:3003/connect/sessions');
    expect(call.init.method).toBe('POST');
    expect((call.init.headers as Record<string, string>).Authorization).toBe('Bearer secret');
    expect(JSON.parse(String(call.init.body))).toEqual({
      tags: { end_user_id: 'app-a:user-x', organization_id: 'app-a' },
      end_user: { id: 'app-a:user-x', email: 'x@example.com' },
      allowed_integrations: ['google-sheet'],
      integrations_config_defaults: {
        'google-sheet': { connection_config: { oauth_scopes_override: 'scope.read,scope.write' } },
      },
    });
  });

  it('builds the connect link when Nango returns none', async () => {
    const nango = fakeNango(() => json(201, { data: { token: 'a b' } }));

    const session = await new NangoProvider({
      serverUrl: 'http://nango:3003',
      secretKey: 'secret',
      connectUrl: 'http://localhost:3009/',
      transport: nango.transport,
    }).createConnectSession({ owner: 'o', appId: 'a', integration: 'i', scopes: [] });

    expect(session.connectLink).toBe('http://localhost:3009/?session_token=a%20b');
  });

  it('lists only the owner’s connections, even when Nango returns others', async () => {
    const nango = fakeNango(() =>
      json(200, {
        connections: [
          {
            connection_id: 'mine',
            provider_config_key: 'google-sheet',
            created: '2026-01-02',
            tags: { end_user_id: 'app-a:x' },
          },
          {
            connection_id: 'old',
            provider_config_key: 'google-sheet',
            created: '2026-01-01',
            end_user: { id: 'app-a:x' },
          },
          { connection_id: 'theirs', provider_config_key: 'google-sheet', tags: { end_user_id: 'app-a:y' } },
          { connection_id: 'other-app', provider_config_key: 'google-sheet', tags: { end_user_id: 'app-b:x' } },
          { connection_id: 'slack', provider_config_key: 'slack', tags: { end_user_id: 'app-a:x' }, errors: [{}] },
        ],
      }),
    );

    const list = await provider(nango.transport).listConnections('app-a:x', 'google-sheet');

    expect(list.map((item) => item.id)).toEqual(['mine', 'old']);
    expect(nango.calls[0].url.searchParams.get('tags[end_user_id]')).toBe('app-a:x');

    const all = await provider(nango.transport).listConnections('app-a:x');
    expect(all.find((item) => item.id === 'slack')?.broken).toBe(true);
  });

  it('disconnects, and treats an already removed connection as done', async () => {
    const nango = fakeNango((call) =>
      call.url.pathname.endsWith('/gone') ? json(404, {}) : json(200, { success: true }),
    );

    const nangoProvider = provider(nango.transport);

    await nangoProvider.deleteConnection('conn 1', 'google-sheet');
    await nangoProvider.deleteConnection('gone', 'google-sheet');

    expect(nango.calls[0].init.method).toBe('DELETE');
    expect(nango.calls[0].url.pathname).toBe('/connections/conn%201');
    expect(nango.calls[0].url.searchParams.get('provider_config_key')).toBe('google-sheet');
  });

  it('proxies with the connection and integration, forwarding app headers through Nango’s prefix', async () => {
    const nango = fakeNango(() => json(200, { ok: true }));

    const response = await provider(nango.transport).proxy({
      connectionId: 'conn-1',
      integration: 'google-sheet',
      method: 'POST',
      path: 'v4/spreadsheets/abc:batchUpdate?x=1',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Thing': 'y' },
      body: '{}',
    });

    expect(await response.json()).toEqual({ ok: true });
    expect(nango.calls[0].url.href).toBe('http://nango:3003/proxy/v4/spreadsheets/abc:batchUpdate?x=1');
    expect(nango.calls[0].init.headers).toEqual({
      Authorization: 'Bearer secret',
      'Connection-Id': 'conn-1',
      'Provider-Config-Key': 'google-sheet',
      'Content-Type': 'application/json',
      'Nango-Proxy-X-Goog-Thing': 'y',
    });
  });

  it('turns refusals into plain messages', async () => {
    const refused = fakeNango(() => json(401, {}));
    await expect(provider(refused.transport).listIntegrations()).rejects.toMatchObject({ code: 'unauthorized' });

    const down: Transport = async () => {
      throw new Error('ECONNREFUSED');
    };
    await expect(provider(down).listIntegrations()).rejects.toMatchObject({ code: 'unreachable' });
  });
});

describe('testing the Nango workspace keys', () => {
  it('lists integrations, which only reads', async () => {
    const nango = fakeNango(() =>
      json(200, { data: [{ unique_key: 'google-sheet', provider: 'google-sheet', display_name: 'Google Sheets' }] }),
    );

    await expect(
      testConnectionService({ serverUrl: 'http://nango:3003', secretKey: 'secret' }, nango.transport),
    ).resolves.toEqual({ ok: true, message: 'It works. Apps can connect to: Google Sheets.' });
    await expect(testConnectionService({ serverUrl: 'http://nango:3003', secretKey: '' })).resolves.toMatchObject({
      ok: false,
    });
    await expect(testConnectionService({ serverUrl: 'not a url', secretKey: 'x' })).resolves.toMatchObject({
      ok: false,
    });
  });
});

describe('app keys', () => {
  const master = 'k'.repeat(40);
  const appId = '11111111-1111-4111-8111-111111111111';

  it('name one app and one environment, and the app host accepts them', async () => {
    const key = await deriveAppKey(master, appId, 'prod');

    expect(await verifyAppKey(key, [master])).toEqual({ appId, env: 'prod' });

    // The app host (apphost/connections.mjs, verifyAppKey) checks it with the same HMAC.
    const hostSignature = createHmac('sha256', master).update(`devr-app-key:v1:${appId}:prod`).digest('base64url');
    expect(key).toBe(`syk1.${appId}.prod.${hostSignature}`);
    expect(await verifyAppKey(key.replace('.prod.', '.dev.'), [master])).toBeNull();
    expect(await verifyAppKey(key, ['o'.repeat(40)])).toBeNull();
    expect(await verifyAppKey(key, ['o'.repeat(40), master])).toEqual({ appId, env: 'prod' });
    await expect(deriveAppKey('short', appId, 'prod')).rejects.toThrow();
  });
});
