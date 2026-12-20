import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanName,
  cleanType,
  fileSettings,
  linkExpiry,
  linkKey,
  serveHeaders,
  signLink,
  typeAllowed,
  verifyLink,
} from './files.mjs';

test('files are off unless the config has a files section', () => {
  assert.equal(fileSettings({ roles: ['admin'] }), null);

  const settings = fileSettings({ files: { maxMB: 99, types: ['image/*'] } });
  assert.deepEqual(settings.read, ['owner']);
  assert.deepEqual(settings.upload, ['users']);
  assert.equal(settings.maxBytes, 25 * 1024 * 1024);
  assert.equal(settings.allowPublic, true);
});

test('type patterns and cleaning', () => {
  assert.ok(typeAllowed('image/png', ['image/*']));
  assert.ok(!typeAllowed('text/html', ['image/*', 'application/pdf']));
  assert.ok(typeAllowed('anything/x', null));
  assert.equal(cleanType('Image/PNG; charset=x'), 'image/png');
  assert.equal(cleanType('<script>'), 'application/octet-stream');
  assert.equal(cleanName('../../etc/passwd'), '....etcpasswd');
  assert.equal(cleanName('..'), 'file');
  assert.equal(cleanName('a\u0000b.png'), 'ab.png');
});

test('only safe types show in the browser; the rest download, all sandboxed', () => {
  const html = serveHeaders({ name: 'x.html', type: 'text/html', size: 3, public: true });
  assert.equal(html['Content-Type'], 'application/octet-stream');
  assert.match(html['Content-Disposition'], /^attachment;/);
  assert.match(html['Content-Security-Policy'], /^sandbox;/);

  const svg = serveHeaders({ name: 'logo.svg', type: 'image/svg+xml', size: 3, public: true });
  assert.match(svg['Content-Disposition'], /^attachment;/);

  const png = serveHeaders({ name: 'café "1".png', type: 'image/png', size: 3, public: false });
  assert.equal(png['Content-Type'], 'image/png');
  assert.match(png['Content-Disposition'], /^inline; filename="caf_ _1_.png"; filename\*=UTF-8''caf%C3%A9%20%221%22.png$/);
  assert.equal(png['X-Content-Type-Options'], 'nosniff');
  assert.match(png['Cache-Control'], /^private/);

  const pdf = serveHeaders({ name: 'a.pdf', type: 'application/pdf', size: 3, public: true });
  assert.equal(pdf['Content-Type'], 'application/pdf');
  assert.match(pdf['Content-Disposition'], /^attachment;/);
  assert.match(pdf['Content-Security-Policy'], /^sandbox;.*default-src 'none'/);

  for (const type of ['text/plain', 'video/mp4', 'application/javascript', 'text/xml', 'application/xhtml+xml']) {
    const headers = serveHeaders({ name: 'f', type, size: 1, public: true });
    assert.match(headers['Content-Disposition'], /^attachment;/, type);
    assert.match(headers['Content-Security-Policy'], /frame-ancestors 'none'/, type);
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  }

  for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']) {
    assert.match(serveHeaders({ name: 'i', type, size: 1, public: true })['Content-Disposition'], /^inline;/, type);
  }

  assert.equal(serveHeaders({ name: 'x.js', type: 'application/javascript', size: 1 })['Content-Type'], 'application/octet-stream');
});

test('signed links work for their file until they expire', () => {
  const key = linkKey('k'.repeat(40));
  const file = { app_id: 'a', env: 'prod', id: 'f1' };
  const now = 1_800_000_000;
  const exp = linkExpiry(now);

  assert.ok(exp - now >= 3600);
  const sig = signLink(key, file, exp);
  assert.ok(verifyLink(key, file, exp, sig, now));
  assert.ok(!verifyLink(key, { ...file, id: 'f2' }, exp, sig, now), 'another file');
  assert.ok(!verifyLink(key, { ...file, env: 'dev' }, exp, sig, now), 'another environment');
  assert.ok(!verifyLink(key, file, exp, sig, exp + 1), 'expired');
  assert.ok(!verifyLink(key, file, exp + 3600, sig, now), 'extended');
  assert.ok(!verifyLink(linkKey('z'.repeat(40)), file, exp, sig, now), 'another key');
  assert.ok(!verifyLink(key, file, 'abc', sig, now));
});
