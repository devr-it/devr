import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addressMode,
  appAddressConfig,
  appApiUrl,
  appFromUrl,
  appUrl,
  connectionsServerUrl,
  hostTarget,
  isAppSlug,
  mountPath,
  normalizeDomain,
  ownAddressFor,
  parseAppLabel,
  parseFilePath,
} from './app-address.mjs';

const own = appAddressConfig({ APP_HOST_DOMAIN: 'apps.example.com' });
const shared = appAddressConfig({ APP_HOST_URL: 'https://host.example.com/' });

test('reads the two settings', () => {
  assert.deepEqual(own, { base: 'https://apps.example.com', domain: 'apps.example.com' });
  assert.deepEqual(shared, { base: 'https://host.example.com', domain: '' });
  assert.deepEqual(appAddressConfig({}), { base: '', domain: '' });
  assert.equal(addressMode(own), 'own');
  assert.equal(addressMode(shared), 'shared');
  assert.equal(normalizeDomain('https://*.Apps.Example.com:443/'), 'apps.example.com');
  assert.equal(normalizeDomain('not a domain'), '');
  assert.equal(normalizeDomain('-bad.example.com'), '');
});

test('own address: one DNS label per app and environment', () => {
  assert.equal(appUrl(own, 'orders', 'prod'), 'https://orders.apps.example.com/');
  assert.equal(appUrl(own, 'orders', 'dev'), 'https://orders--dev.apps.example.com/');
  assert.equal(appApiUrl(own, 'orders', 'dev'), 'https://orders--dev.apps.example.com/_api/');
  assert.equal(mountPath('dev', 'orders', 'own'), '/');
});

test('own address keeps the scheme and port of APP_HOST_URL when it is the bare domain', () => {
  const local = appAddressConfig({ APP_HOST_DOMAIN: 'apps.localhost', APP_HOST_URL: 'http://apps.localhost:8080' });
  assert.equal(appUrl(local, 'orders', 'dev'), 'http://orders--dev.apps.localhost:8080/');

  // APP_HOST_URL elsewhere (the old address): apps are still https on the domain.
  const moved = appAddressConfig({ APP_HOST_DOMAIN: 'apps.example.com', APP_HOST_URL: 'https://old.up.railway.app' });
  assert.equal(appUrl(moved, 'orders', 'prod'), 'https://orders.apps.example.com/');
  assert.equal(connectionsServerUrl(moved), 'https://old.up.railway.app/_connections/');
});

test('shared origin: paths', () => {
  assert.equal(appUrl(shared, 'orders', 'prod'), 'https://host.example.com/orders/');
  assert.equal(appUrl(shared, 'orders', 'dev'), 'https://host.example.com/_dev/orders/');
  assert.equal(appUrl(appAddressConfig({}), 'orders', 'prod'), null);
  assert.equal(connectionsServerUrl(shared), 'https://host.example.com/_connections/');
  assert.equal(connectionsServerUrl(appAddressConfig({})), null);
});

test('only valid slugs make addresses', () => {
  assert.equal(isAppSlug('orders-2'), true);
  assert.equal(isAppSlug('Orders'), false);
  assert.equal(isAppSlug('orders-'), false);
  assert.equal(isAppSlug('orders--dev'), false);
  assert.equal(appUrl(own, 'a.b', 'prod'), null);
  assert.deepEqual(parseAppLabel('orders--dev'), { slug: 'orders', env: 'dev' });
  assert.deepEqual(parseAppLabel('orders'), { slug: 'orders', env: 'prod' });
  assert.equal(parseAppLabel('--dev'), null);
});

test('routes Host headers', () => {
  assert.deepEqual(hostTarget(own, 'orders.apps.example.com'), { kind: 'app', slug: 'orders', env: 'prod' });
  assert.deepEqual(hostTarget(own, 'Orders--Dev.apps.example.com:443'), { kind: 'app', slug: 'orders', env: 'dev' });
  assert.deepEqual(hostTarget(own, 'apps.example.com'), { kind: 'root' });
  assert.deepEqual(hostTarget(own, 'a.b.apps.example.com'), { kind: 'unknown' });
  assert.deepEqual(hostTarget(own, 'evil.example.com'), { kind: 'unknown' });
  assert.deepEqual(hostTarget(own, 'xapps.example.com'), { kind: 'unknown' });
  assert.deepEqual(hostTarget(own, 'bad_slug.apps.example.com'), { kind: 'unknown' });
  assert.deepEqual(hostTarget(own, undefined), { kind: 'unknown' });
  assert.deepEqual(hostTarget(shared, 'host.example.com'), { kind: 'unknown' });
});

test('reads addresses back (sign-in return check)', () => {
  assert.deepEqual(appFromUrl(own, 'https://orders.apps.example.com/admin?x=1'), { slug: 'orders', env: 'prod' });
  assert.deepEqual(appFromUrl(own, 'https://orders--dev.apps.example.com/'), { slug: 'orders', env: 'dev' });
  assert.equal(appFromUrl(own, 'http://orders.apps.example.com/'), null);
  assert.equal(appFromUrl(own, 'https://orders.apps.example.com:444/'), null);
  assert.equal(appFromUrl(own, 'https://apps.example.com/orders/'), null);
  assert.deepEqual(appFromUrl(shared, 'https://host.example.com/_dev/orders/x'), { slug: 'orders', env: 'dev' });
  assert.equal(appFromUrl(shared, 'https://evil.example.com/orders/'), null);
  assert.equal(appFromUrl(shared, 'nope'), null);
});

test('moves old path addresses to the own address, keeping path and query', () => {
  assert.equal(ownAddressFor(own, '/orders/list/7', '?x=1'), 'https://orders.apps.example.com/list/7?x=1');
  assert.equal(ownAddressFor(own, '/_dev/orders/'), 'https://orders--dev.apps.example.com/');
  assert.equal(ownAddressFor(own, '/orders'), 'https://orders.apps.example.com/');
  assert.equal(ownAddressFor(own, '/'), null);
  assert.equal(ownAddressFor(own, '/orders/../x'), null);
  assert.equal(ownAddressFor(shared, '/orders/'), null);
});

test('file paths inside an own origin', () => {
  assert.equal(parseFilePath('/'), 'index.html');
  assert.equal(parseFilePath('/docs/'), 'docs/index.html');
  assert.equal(parseFilePath('/assets/a.js'), 'assets/a.js');
  assert.equal(parseFilePath('/%2e%2e/x'), null);
  assert.equal(parseFilePath('/%E0%A4%A'), null);
});
