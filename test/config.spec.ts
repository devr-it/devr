import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The config sits outside app/, so it has no ~/ path.
// eslint-disable-next-line no-restricted-imports
import { DOM_TESTS } from '../vitest.config';

const root = fileURLToPath(new URL('../', import.meta.url));
const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

describe('test environments', () => {
  it('lists only DOM test files that exist', () => {
    expect(DOM_TESTS.filter((file) => !existsSync(join(root, file)))).toEqual([]);
    expect(new Set(DOM_TESTS).size).toBe(DOM_TESTS.length);
  });

  it('runs every test file in exactly one environment, DOM files in the dom one', () => {
    const listed = JSON.parse(
      execFileSync(process.execPath, [vitest, 'list', '--filesOnly', '--json'], { cwd: root, encoding: 'utf8' }),
    ) as { file: string; projectName: string }[];

    const files = listed.map(({ file }) => relative(root, file));
    expect(new Set(files).size).toBe(files.length);

    const dom = listed.filter(({ projectName }) => projectName === 'dom').map(({ file }) => relative(root, file));
    expect(dom.sort()).toEqual([...DOM_TESTS].sort());
  }, 30_000);
});
