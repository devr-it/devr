import { describe, expect, it } from 'vitest';
import { appHostConfigured, appUrl, contentTypeFor, decodePublishFiles, normalizePublishPath, slugify } from './apps';

const b64 = (text: string) => btoa(text);

describe('app addresses', () => {
  it('slugifies names and avoids reserved words', () => {
    expect(slugify('Fleet Fuel Dashboard!')).toBe('fleet-fuel-dashboard');
    expect(slugify('Café  Orders')).toBe('cafe-orders');
    expect(slugify('admin')).toBe('app-admin');
    expect(slugify('مرحبا')).toBe('app-new');
    expect(slugify('x'.repeat(80)).length).toBeLessThanOrEqual(40);
  });

  it('builds dev and prod links from APP_HOST_URL', () => {
    const env = { APP_HOST_URL: 'https://apps.example/' };
    expect(appUrl(env, 'orders', 'prod')).toBe('https://apps.example/orders/');
    expect(appUrl(env, 'orders', 'dev')).toBe('https://apps.example/_dev/orders/');
    expect(appUrl({}, 'orders', 'prod')).toBeNull();
  });

  it('gives each app its own address when APP_HOST_DOMAIN is set', () => {
    const env = { APP_HOST_DOMAIN: 'apps.example.com', APP_HOST_URL: 'https://apps.example.com' };
    expect(appUrl(env, 'orders', 'prod')).toBe('https://orders.apps.example.com/');
    expect(appUrl(env, 'orders', 'dev')).toBe('https://orders--dev.apps.example.com/');
    expect(appUrl({ APP_HOST_DOMAIN: 'apps.example.com' }, 'orders', 'prod')).toBe('https://orders.apps.example.com/');
    expect(appHostConfigured({ APP_HOST_DOMAIN: 'apps.example.com' })).toBe(true);
    expect(appHostConfigured({})).toBe(false);
  });
});

describe('publish uploads', () => {
  it('normalizes paths and rejects traversal', () => {
    expect(normalizePublishPath('/assets/a.js')).toBe('assets/a.js');
    expect(() => normalizePublishPath('../etc/passwd')).toThrow();
    expect(() => normalizePublishPath('a//b.js')).toThrow();
    expect(() => normalizePublishPath('a/./b.js')).toThrow();
  });

  it('decodes files and types them', () => {
    const files = decodePublishFiles([
      { path: 'index.html', data: b64('<html></html>') },
      { path: 'assets/app-abc12345.js', data: b64('console.log(1)') },
    ]);

    expect(files.map((file) => [file.path, file.type, file.bytes.byteLength])).toEqual([
      ['index.html', 'text/html; charset=utf-8', 13],
      ['assets/app-abc12345.js', 'text/javascript; charset=utf-8', 14],
    ]);
    expect(contentTypeFor('font.woff2')).toBe('font/woff2');
    expect(contentTypeFor('unknown.xyz')).toBe('application/octet-stream');
  });

  it('requires an index.html and rejects junk', () => {
    expect(() => decodePublishFiles([])).toThrow(/no files/);
    expect(() => decodePublishFiles([{ path: 'a.js', data: b64('x') }])).toThrow(/index.html/);
    expect(() =>
      decodePublishFiles([
        { path: 'index.html', data: b64('x') },
        { path: 'index.html', data: b64('y') },
      ]),
    ).toThrow(/Duplicate/);
    expect(() => decodePublishFiles([{ path: 'index.html', data: '%%%' }])).toThrow(/base64/);
  });
});
