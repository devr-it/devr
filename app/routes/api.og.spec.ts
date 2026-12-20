import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loader } from './api.og';

const found = vi.hoisted(() => ({ value: null as null | { name: string; summary: string }, calls: [] as unknown[][] }));

vi.mock('~/lib/.server/team/sql', () => ({
  getTeamEnv: (context: { cloudflare?: { env?: unknown } }) => context.cloudflare?.env ?? {},
  isTeamModeConfigured: (env: { DATABASE_URL?: string }) => Boolean(env.DATABASE_URL),
  withSql: async (_env: unknown, fn: (sql: unknown) => unknown) => fn({}),
  withOrg: async (_env: unknown, _org: string, fn: (sql: unknown) => unknown) => fn({}),
}));

vi.mock('~/lib/.server/team/sharing', () => ({
  // The app's organization is found first (system path), then the card is read there.
  publicAppOrg: async () => (found.value ? 'org-a' : null),
  ogCardFor: async (...args: unknown[]) => {
    found.calls.push(args.slice(2));
    return found.value;
  },
}));

const call = (kind: string, key: string, env: Record<string, string> = { DATABASE_URL: 'postgres://x' }) =>
  loader({ params: { kind, key }, context: { cloudflare: { env } }, request: new Request('http://x') } as never);

describe('share card route', () => {
  beforeEach(() => {
    found.value = null;
    found.calls = [];
  });

  it('draws the app card as an SVG that cannot run script', async () => {
    found.value = { name: 'Room booking', summary: 'Book rooms <fast>' };

    const response = (await call('app', 'rooms.svg')) as Response;
    const body = await response.text();

    expect(found.calls).toEqual([['app', 'rooms']]);
    expect(response.headers.get('Content-Type')).toBe('image/svg+xml; charset=utf-8');
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(body).toContain('Room booking');
    expect(body).toContain('Book rooms &#60;fast&#62;');
  });

  it('gives the plain Devr card for unknown or private apps, never a 404', async () => {
    const response = (await call('share', 'nope.svg')) as Response;

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Devr');
  });

  it('works without a database', async () => {
    const response = (await call('app', 'rooms.svg', {})) as Response;

    expect(found.calls).toEqual([]);
    expect(await response.text()).toMatch(/^<svg /);
  });
});
