import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SYSTEM_REASONS } from './tenant';

/*
 * The system path (across organizations) is used in few, listed places
 * (docs/organizations.md, "Where the system path is used", and for the Cloud
 * code app/cloud/docs/organizations.md). This reads the
 * source: every use names one of SYSTEM_REASONS, and every place that uses it,
 * with its reason, is listed in the doc. Adding one without the doc fails here.
 */

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const cloudDoc = join(root, 'app/cloud/docs/organizations.md');

// The Cloud code documents its own uses next to it; the public tree has only the shared doc.
const doc = [join(root, 'docs/organizations.md'), ...(existsSync(cloudDoc) ? [cloudDoc] : [])]
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');

const SOURCE_DIRS = ['app', 'workers', 'apphost', 'worker'];
const SKIP = /(\.spec\.|\.test\.|test-helper|node_modules)/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];

  for (const name of readdirSync(dir)) {
    const path = join(dir, name);

    if (name === 'node_modules' || (name.startsWith('.') && name !== '.server')) {
      continue;
    }

    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (/\.(ts|tsx|mjs)$/.test(name) && !SKIP.test(path)) {
      out.push(path);
    }
  }

  return out;
}

const USE = /(?:withSystem\(\s*[^,()]+,\s*|asSystem\(\s*)'([^']+)'/g;

const uses = SOURCE_DIRS.flatMap((dir) =>
  sourceFiles(join(root, dir)).flatMap((path) => {
    const text = readFileSync(path, 'utf8');

    return [...text.matchAll(USE)].map((match) => ({ file: relative(root, path), reason: match[1] }));
  }),
);

describe('the system path', () => {
  it('is used somewhere (the scan works)', () => {
    expect(uses.length).toBeGreaterThan(10);
  });

  it('is only used for a listed reason', () => {
    const unknown = uses.filter((use) => !(use.reason in SYSTEM_REASONS));
    expect(unknown).toEqual([]);
  });

  it('is listed in docs/organizations.md wherever it is used, with its reason', () => {
    const missing = uses
      .filter((use) => !doc.includes(`| \`${use.file}\` | \`${use.reason}\``))
      .map((use) => `${use.file} (${use.reason})`);

    expect([...new Set(missing)]).toEqual([]);
  });

  it('documents every reason', () => {
    const undocumented = Object.keys(SYSTEM_REASONS).filter((reason) => !doc.includes(`\`${reason}\``));
    expect(undocumented).toEqual([]);
  });

  it('is switched on directly only by the connection code', () => {
    const allowed = new Set([
      'app/lib/.server/team/sql.ts',
      'app/lib/.server/team/org-schema.ts',
      'app/lib/.server/team/tenant.ts',
      'apphost/tenancy.mjs',
    ]);
    const direct = SOURCE_DIRS.flatMap((dir) => sourceFiles(join(root, dir)))
      .filter((path) => /devr\.system'?\s*[:=]|'devr\.system'/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(root, path))
      .filter((file) => !allowed.has(file));

    expect(direct).toEqual([]);
  });
});
