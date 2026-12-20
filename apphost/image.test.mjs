import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

// The image copies files by name; a module left out crashes the host at start.
test('the Dockerfile copies every app host module', () => {
  const dockerfile = readFileSync(new URL('./Dockerfile', import.meta.url), 'utf-8');
  const copied = new Set(
    dockerfile
      .split('\n')
      .filter((line) => line.startsWith('COPY '))
      .flatMap((line) => line.split(/\s+/).slice(1, -1)),
  );
  const modules = readdirSync(new URL('.', import.meta.url)).filter(
    (name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs'),
  );

  for (const name of modules) {
    assert.ok(copied.has(name), `${name} is missing from the Dockerfile COPY line`);
  }
});
