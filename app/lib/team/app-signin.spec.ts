import { describe, expect, it } from 'vitest';
import { appAddressConfig } from './app-address';
import { parseSigninRequest, returnAllowed, devrSettings } from './app-signin';

const hex = (length: number) => 'a'.repeat(length);

describe('sign in with Devr', () => {
  it('reads redirect and preview requests', () => {
    expect(
      parseSigninRequest(
        new URLSearchParams({ app: 'orders', env: 'prod', state: hex(32), return: 'https://apps.x/orders/' }),
      ),
    ).toEqual({ slug: 'orders', env: 'prod', mode: 'redirect', state: hex(32), returnUrl: 'https://apps.x/orders/' });

    expect(parseSigninRequest(new URLSearchParams({ app: 'orders', env: 'dev', challenge: hex(64) }))).toMatchObject({
      mode: 'preview',
    });
  });

  it('refuses the preview flow for Prod and malformed values', () => {
    expect(parseSigninRequest(new URLSearchParams({ app: 'orders', env: 'prod', challenge: hex(64) }))).toHaveProperty(
      'error',
    );
    expect(parseSigninRequest(new URLSearchParams({ app: 'Orders!', env: 'dev', challenge: hex(64) }))).toHaveProperty(
      'error',
    );
    expect(
      parseSigninRequest(new URLSearchParams({ app: 'orders', env: 'dev', state: 'short', return: 'x' })),
    ).toHaveProperty('error');
  });

  it('only returns codes to the app itself on the app host', () => {
    const host = 'https://apps.example.com';

    expect(returnAllowed('https://apps.example.com/orders/admin?x=1', host, 'orders', 'prod')).toBe(true);
    expect(returnAllowed('https://apps.example.com/orders', host, 'orders', 'prod')).toBe(true);
    expect(returnAllowed('https://apps.example.com/_dev/orders/', host, 'orders', 'dev')).toBe(true);
    expect(returnAllowed('https://apps.example.com/_dev/orders/', host, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('https://apps.example.com/orders-evil/', host, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('https://apps.example.com/other/', host, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('https://evil.example/orders/', host, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('https://me:pw@apps.example.com/orders/', host, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('http://apps.example.com/orders/', 'http://apps.example.com', 'orders', 'prod')).toBe(false);
    expect(returnAllowed('http://localhost:5191/orders/', 'http://localhost:5191', 'orders', 'prod')).toBe(true);
    expect(returnAllowed('not a url', host, 'orders', 'prod')).toBe(false);
  });

  it("with own addresses, only returns codes to the app's own origin", () => {
    const own = appAddressConfig({ APP_HOST_DOMAIN: 'apps.example.com' });

    expect(returnAllowed('https://orders.apps.example.com/admin?x=1', own, 'orders', 'prod')).toBe(true);
    expect(returnAllowed('https://orders--dev.apps.example.com/', own, 'orders', 'dev')).toBe(true);
    expect(returnAllowed('https://orders--dev.apps.example.com/', own, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('https://evil.apps.example.com/', own, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('https://orders.apps.example.com.evil.test/', own, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('https://apps.example.com/orders/', own, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('http://orders.apps.example.com/', own, 'orders', 'prod')).toBe(false);
    expect(returnAllowed('https://me:pw@orders.apps.example.com/', own, 'orders', 'prod')).toBe(false);
  });

  it('reads the devr section', () => {
    expect(devrSettings(null)).toEqual({ enabled: false, access: 'team', only: false });
    expect(devrSettings({ devr: { access: 'project', only: true } })).toEqual({
      enabled: true,
      access: 'project',
      only: true,
    });
    expect(devrSettings({ devr: { enabled: false } }).enabled).toBe(false);
  });
});
