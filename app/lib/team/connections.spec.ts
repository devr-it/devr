import { describe, expect, it } from 'vitest';
import { parseBackendConfig } from './backend-config';
import { connectionLabel, connectionOwner, parseManifest, planProxyRequest, ProxyRequestError } from './connections';

describe('app manifest connections', () => {
  it('accepts catalogue ids with scopes and modes, filling defaults', () => {
    const result = parseManifest(
      JSON.stringify({
        connections: [
          { provider: 'google-sheet', scopes: ['https://www.googleapis.com/auth/spreadsheets'] },
          { provider: 'slack', mode: 'shared', label: 'Team Slack', integration: 'team-slack' },
        ],
      }),
    );

    expect(result).toEqual({
      manifest: {
        connections: [
          { provider: 'google-sheet', scopes: ['https://www.googleapis.com/auth/spreadsheets'], mode: 'per-person' },
          { provider: 'slack', mode: 'shared', label: 'Team Slack', integration: 'team-slack', scopes: [] },
        ],
      },
    });
  });

  it('keeps other keys of devr.json and allows no connections', () => {
    expect(parseManifest('{"name":"x"}')).toEqual({ manifest: { name: 'x', connections: [] } });
  });

  it('explains what is wrong', () => {
    const errorOf = (value: unknown) => {
      const result = parseManifest(JSON.stringify(value));
      return 'error' in result ? result.error : '';
    };

    expect(errorOf({ connections: [{ provider: 'Google Sheets' }] })).toContain('connections.0.provider');
    expect(errorOf({ connections: [{ provider: 'slack', mode: 'everyone' }] })).toContain('connections.0.mode');
    expect(errorOf({ connections: [{ provider: 'slack', scopes: ['a b'] }] })).toContain('scopes');
    expect(errorOf({ connections: [{ provider: 'slack' }, { provider: 'slack' }] })).toContain('listed twice');
    expect(errorOf({ connections: [{ provider: 'slack', token: 'x' }] })).toContain('connections.0');
    expect(parseManifest('{')).toEqual({ error: expect.stringContaining('not valid JSON') });
  });

  it('is part of studio.backend.json for front-end apps', () => {
    const base = { roles: ['admin'], collections: {} };

    expect(
      parseBackendConfig(JSON.stringify({ ...base, connections: [{ provider: 'hubspot', mode: 'shared' }] })),
    ).toMatchObject({ config: { connections: [{ provider: 'hubspot', mode: 'shared', scopes: [] }] } });
    expect(parseBackendConfig(JSON.stringify({ ...base, connections: [{ provider: '' }] }))).toEqual({
      error: expect.stringContaining('connections.0.provider'),
    });
  });
});

describe('connection owners', () => {
  it('is per app and per person, or one shared account per app', () => {
    expect(connectionOwner('app-a', 'per-person', 'u1')).toBe('app-a:u1');
    expect(connectionOwner('app-a', 'shared', null)).toBe('app-a:shared');
    expect(() => connectionOwner('app-a', 'per-person', null)).toThrow();
    expect(() => connectionOwner('app-a', 'per-person', 'shared')).toThrow();
  });

  it('labels buttons', () => {
    expect(connectionLabel({ provider: 'google-sheet' })).toBe('Google Sheet');
    expect(connectionLabel({ provider: 'slack', label: 'Team Slack' })).toBe('Team Slack');
  });
});

describe('proxied requests', () => {
  it('keeps calls on the tool’s own API', () => {
    expect(planProxyRequest({ path: '/v1/items?a=1', query: { b: [2, 3] } })).toEqual({
      method: 'GET',
      path: 'v1/items?a=1&b=2&b=3',
      headers: {},
      body: undefined,
    });

    const post = planProxyRequest({ method: 'patch', path: 'v1/items/1', body: { done: true } });
    expect(post).toMatchObject({
      method: 'PATCH',
      body: '{"done":true}',
      headers: { 'Content-Type': 'application/json' },
    });

    for (const path of ['https://evil.example.com', '//evil.example.com/x', '../x', 'a/%2E%2E/b', 'a\\b', '']) {
      expect(() => planProxyRequest({ path }), path).toThrow(ProxyRequestError);
    }

    for (const header of ['Authorization', 'connection-id', 'Base-Url-Override', 'Nango-Proxy-Foo']) {
      expect(() => planProxyRequest({ path: 'x', headers: { [header]: 'v' } }), header).toThrow(ProxyRequestError);
    }
  });
});
