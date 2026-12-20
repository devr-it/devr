import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

/*
 * Community, the default edition, allows every model call the spending limits
 * allow, meters nothing, has no edition pages, and never loads the Cloud
 * module. Code outside app/cloud/ reaches Cloud only through the @devr/cloud
 * alias, which has a Community stand-in, so the public tree builds without
 * app/cloud/.
 */

const { cloudLoaded } = vi.hoisted(() => ({ cloudLoaded: vi.fn() }));

vi.mock('@devr/cloud/.server/edition', async (importOriginal) => {
  cloudLoaded();
  return importOriginal();
});

const { COMMUNITY_EDITION, editionName } = await import('~/lib/edition');
const { CLOUD_CODE_PRESENT } = await import('@devr/cloud/present');
const { getEdition } = await import('~/lib/.server/edition');

const root = fileURLToPath(new URL('../../', import.meta.url));

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('editions', () => {
  it('is Community unless DEVR_EDITION is cloud', () => {
    expect(editionName({})).toBe('community');
    expect(editionName(undefined)).toBe('community');
    expect(editionName({ DEVR_EDITION: 'community' })).toBe('community');
    expect(editionName({ DEVR_EDITION: 'enterprise' })).toBe('community');
    expect(editionName({ DEVR_EDITION: ' Cloud ' })).toBe(CLOUD_CODE_PRESENT ? 'cloud' : 'community');
  });

  it('in Community allows every call, meters nothing and has no edition pages, without loading Cloud', async () => {
    const env = { DATABASE_URL: 'postgres://unused' };
    const edition = await getEdition(env);

    expect(edition).toBe(COMMUNITY_EDITION);
    expect(edition.platformKeysOnly).toBe(false);
    expect(edition.openSignup).toBe(false);
    expect(await edition.checkAllowance(env, { id: 'u1', role: 'member' })).toEqual({ allowed: true, remaining: null });
    await edition.chargeUsage(env, [{ userId: 'u1', costUsd: 10, task: 'build' }]);
    expect(edition.unitsFor(env, 10)).toBe(0);
    expect(edition.amountText(env, 10)).toBe('$10.00');
    await expect(edition.chores(env)).resolves.toBeUndefined();
    expect(edition.health(env)).toBeNull();
    expect(edition.unavailable(env)).toBeNull();

    const response = await edition.handle('any', 'page', {
      request: new Request('http://localhost/x'),
      env,
      user: null,
    });

    expect(response.status).toBe(404);
    expect(cloudLoaded).not.toHaveBeenCalled();
  });

  it('keeps Cloud code behind the @devr/cloud alias, with a stand-in for each entry point', () => {
    const outside = filesUnder(join(root, 'app')).filter((file) => !relative(root, file).startsWith('app/cloud/'));

    // Tests may reach into app/cloud/ directly; product code may not.
    const direct = outside.filter(
      (file) => !/\.spec\.tsx?$/.test(file) && /from '~\/cloud\//.test(readFileSync(file, 'utf8')),
    );

    expect(direct.map((file) => relative(root, file))).toEqual([]);

    const aliased = new Set(
      outside.flatMap((file) =>
        [...readFileSync(file, 'utf8').matchAll(/'@devr\/cloud\/([^']+)'/g)].map((match) => match[1]),
      ),
    );

    expect(aliased.size).toBeGreaterThan(0);

    const isFile = (base: string) =>
      ['.ts', '.tsx'].some((ext) => {
        try {
          return statSync(`${base}${ext}`).isFile();
        } catch {
          return false;
        }
      });

    for (const entry of aliased) {
      expect(isFile(join(root, 'app/lib/cloud-absent', entry)), `app/lib/cloud-absent/${entry} is missing`).toBe(true);

      // With the Cloud code present, it has the real module for every stand-in.
      if (existsSync(join(root, 'app/cloud'))) {
        expect(isFile(join(root, 'app/cloud', entry)), `app/cloud/${entry} is missing`).toBe(true);
      }
    }
  });
});
