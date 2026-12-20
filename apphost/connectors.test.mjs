import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { allow, decryptSecret, planCall, upstreamUrl } from './connectors.mjs';

test('only listed calls go through', () => {
  assert.equal(planCall('stripe', 'POST', 'v1/checkout/sessions').path, 'v1/checkout/sessions');
  assert.equal(planCall('stripe', 'GET', 'v1/checkout/sessions/cs_test_123').path, 'v1/checkout/sessions/cs_test_123');
  assert.equal(planCall('stripe', 'GET', 'v1/customers').error, 'not_allowed');
  assert.equal(planCall('stripe', 'DELETE', 'v1/products').error, 'not_allowed');
  assert.equal(planCall('stripe', 'POST', 'v1/checkout/sessions/../../v1/refunds').error, 'not_allowed');
  assert.equal(planCall('openai', 'POST', 'v1/files').error, 'not_allowed');
  assert.equal(planCall('anthropic', 'POST', 'v1/messages').path, 'v1/messages');
  assert.equal(planCall('slack', 'POST', '').path, '');
  assert.equal(planCall('nope', 'GET', '').error, 'unknown_service');
  assert.equal(planCall('constructor', 'GET', '').error, 'unknown_service');
});

test('upstream URLs stay on the service host', () => {
  const plan = planCall('stripe', 'GET', 'v1/products');
  assert.equal(upstreamUrl(plan.spec, plan.path, 'sk', '?limit=3'), 'https://api.stripe.com/v1/products?limit=3');

  const slack = planCall('slack', 'POST', '');
  assert.equal(upstreamUrl(slack.spec, slack.path, 'https://hooks.slack.com/services/T/B/x'), 'https://hooks.slack.com/services/T/B/x');
  assert.throws(() => upstreamUrl(slack.spec, slack.path, 'https://evil.example.com/x'));
});

test('decrypts values sealed by Devr, bound to their context', async () => {
  const master = 'k'.repeat(40);
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(master), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode('devr/team-secrets'),
      info: new TextEncoder().encode('aes-256-gcm v1'),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const context = 'project-secret:p1:dev:STRIPE_SECRET_KEY';
  const sealed = Buffer.from(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) }, key, new TextEncoder().encode('sk_test_1')),
  );
  const value = `v1.${Buffer.from(iv).toString('base64url')}.${sealed.toString('base64url')}`;

  assert.equal(await decryptSecret(master, value, context), 'sk_test_1');
  await assert.rejects(decryptSecret(master, value, 'project-secret:p2:dev:STRIPE_SECRET_KEY'));
});

test('rate limit resets each minute', () => {
  for (let i = 0; i < 3; i++) assert.equal(allow('t', 3, 1000), true);
  assert.equal(allow('t', 3, 1000), false);
  assert.equal(allow('t', 3, 62_000), true);
});
