import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appFromReferer, cacheControlFor, injectIntoHtml, isSpaRoute, pageSecurityHeaders, parseAppPath } from './lib.mjs';

test('parses prod and dev app paths', () => {
  assert.deepEqual(parseAppPath('/orders/'), { env: 'prod', slug: 'orders', filePath: 'index.html', needsSlash: false });
  assert.deepEqual(parseAppPath('/_dev/orders/assets/a.js'), {
    env: 'dev',
    slug: 'orders',
    filePath: 'assets/a.js',
    needsSlash: false,
  });
  assert.equal(parseAppPath('/orders').needsSlash, true);
  assert.equal(parseAppPath('/orders/docs/').filePath, 'docs/index.html');
});

test('rejects traversal and bad slugs', () => {
  assert.equal(parseAppPath('/orders/../secret'), null);
  assert.equal(parseAppPath('/orders/%2e%2e/x'), null);
  assert.equal(parseAppPath('/Bad_Slug/'), null);
  assert.equal(parseAppPath('/%E0%A4%A/'), null);
});

test('resolves absolute asset requests through the referer on the same host', () => {
  assert.deepEqual(appFromReferer('https://apps.example/_dev/orders/list', 'apps.example'), { env: 'dev', slug: 'orders' });
  assert.equal(appFromReferer('https://evil.example/orders/', 'apps.example'), null);
  assert.equal(appFromReferer(undefined, 'apps.example'), null);
});

test('falls back to index.html only for page routes', () => {
  assert.equal(isSpaRoute('orders/42', '*/*'), true);
  assert.equal(isSpaRoute('assets/missing.js', '*/*'), false);
  assert.equal(isSpaRoute('report.pdf', 'text/html,*/*'), true);
});

test('injects base, config and the dev badge', () => {
  const html = '<!doctype html><html><head><title>x</title></head><body><div id="root"></div></body></html>';
  const dev = injectIntoHtml(html, { env: 'dev', slug: 'orders', releaseNumber: 3 });

  assert.match(dev, /<head><base href="\/_dev\/orders\/"><script>window.__STUDIO__=/);
  assert.match(dev, /DEV · #3<\/div><\/body>/);

  const prod = injectIntoHtml(html, { env: 'prod', slug: 'orders', releaseNumber: 3 });
  assert.match(prod, /<base href="\/orders\/">/);
  assert.doesNotMatch(prod, /__studio_dev_badge/);

  // With its own address the app is mounted at "/".
  const own = injectIntoHtml(html, { env: 'dev', slug: 'orders', releaseNumber: 3, base: '/' });
  assert.match(own, /<base href="\/">/);
  assert.match(own, /"base":"\/"/);

  const withBase = injectIntoHtml('<head><base href="/x/"></head>', { env: 'prod', slug: 'orders', releaseNumber: 1 });
  assert.equal(withBase.match(/<base /g).length, 1);
});

test('config cannot break out of the script tag', () => {
  const html = injectIntoHtml('<head></head>', { env: 'prod', slug: 'a', releaseNumber: '</script><script>alert(1)' });
  assert.doesNotMatch(html, /<\/script><script>alert/);
});

test('caches hashed assets forever and revalidates the rest', () => {
  assert.equal(cacheControlFor('assets/index-B9x2kQ1a.js', 'text/javascript'), 'public, max-age=31536000, immutable');
  assert.equal(cacheControlFor('index.html', 'text/html; charset=utf-8'), 'no-cache');
  assert.equal(cacheControlFor('logo.png', 'image/png'), 'public, max-age=0, must-revalidate');
});

test('app pages may only be framed by Devr', () => {
  const withStudio = pageSecurityHeaders('https://studio.example.com');
  assert.equal(
    withStudio['Content-Security-Policy'],
    "frame-ancestors https://studio.example.com; object-src 'none'; base-uri 'self'",
  );
  assert.equal(withStudio['X-Content-Type-Options'], 'nosniff');
  assert.match(pageSecurityHeaders('')['Content-Security-Policy'], /^frame-ancestors 'none';/);
});
