import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { installConsoleRedaction, redactError, redactSecrets } from './redact.mjs';

test('keys, tokens and passwords are redacted from log text', () => {
  const text = [
    'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv',
    'sk-proj-AbCdEfGhIjKlMnOpQrStUv',
    'ghp_AbCdEfGhIjKlMnOpQrStUvWx',
    'github_pat_11ABCDEFG0123456789_abcdefghij',
    'Authorization: Bearer abcdefghijklmnop',
    'RAILWAY_TOKEN=3f2a9c1e-7b4d-4e8f-9a0b-1c2d3e4f5a6b',
    'postgres://app:hunter2pass@db:5432/x',
  ].join(' ');
  const out = redactSecrets(text);

  assert.doesNotMatch(out, /AbCdEf|abcdefghijklmnop|3f2a9c1e|hunter2/);
  assert.match(out, /sk-ant-\[REDACTED\]/);
  assert.match(redactError(new Error('bad ghp_AbCdEfGhIjKlMnOpQrStUvWx')), /ghp_\[REDACTED\]/);
});

test('console redaction', () => {
  const lines = [];
  const fake = { log() {}, info() {}, warn() {}, debug() {}, trace() {}, error: (...args) => lines.push(args) };
  installConsoleRedaction(fake);
  fake.error('Request failed', new Error('sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv'));
  assert.doesNotMatch(JSON.stringify(lines), /AbCdEf/);
});

// Same rules as the Studio's copy (skipped when the app host is built on its own).
const studioCopy = new URL('../app/utils/redact.ts', import.meta.url);

test('rules match app/utils/redact.ts', { skip: !existsSync(studioCopy) }, () => {
  const rules = (source) => source.slice(source.indexOf('= ['), source.indexOf('\n];') + 3);
  assert.equal(
    rules(readFileSync(new URL('./redact.mjs', import.meta.url), 'utf8')),
    rules(readFileSync(studioCopy, 'utf8')),
  );
});
