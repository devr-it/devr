import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionCookie } from './backend.mjs';

const req = (headers) => ({ headers, socket: {} });
const ctx = { env: 'prod', mount: '/orders/' };

test('session cookies are per app path, HttpOnly, SameSite=Lax and Secure off local http', () => {
  const remote = sessionCookie(req({ host: 'apps.example.com', 'x-forwarded-proto': 'https' }), ctx, 'tok', 60);
  assert.equal(remote, 'studio_session=tok; Path=/orders/; HttpOnly; SameSite=Lax; Max-Age=60; Secure');

  // Behind a proxy that does not say https, still Secure unless the host is this machine.
  assert.match(sessionCookie(req({ host: 'apps.example.com' }), ctx, 'tok', 60), /; Secure$/);
  assert.doesNotMatch(sessionCookie(req({ host: 'localhost:8080' }), ctx, 'tok', 60), /Secure/);

  const dev = sessionCookie(req({ host: 'x.test' }), { env: 'dev', mount: '/_dev/orders/' }, null, 0);
  assert.equal(dev, 'studio_dev_session=; Path=/_dev/orders/; HttpOnly; SameSite=Lax; Max-Age=0; Secure');
});

test('with its own address the cookie is host-only: __Host- prefix, Path=/, no Domain', () => {
  const own = { env: 'prod', mount: '/', ownOrigin: true };
  const remote = sessionCookie(req({ host: 'orders.apps.example.com', 'x-forwarded-proto': 'https' }), own, 'tok', 60);
  assert.equal(remote, '__Host-studio_session=tok; Path=/; HttpOnly; SameSite=Lax; Max-Age=60; Secure');
  assert.doesNotMatch(remote, /Domain=/i);

  const dev = sessionCookie(req({ host: 'orders--dev.apps.example.com' }), { ...own, env: 'dev' }, null, 0);
  assert.equal(dev, '__Host-studio_dev_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure');

  // Plain http on this machine can't be Secure, so it can't carry the prefix either.
  const local = sessionCookie(req({ host: 'orders.apps.localhost:8080' }), own, 'tok', 60);
  assert.equal(local, 'studio_session=tok; Path=/; HttpOnly; SameSite=Lax; Max-Age=60');
});
