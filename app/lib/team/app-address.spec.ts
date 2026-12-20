import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appAddress, appAddressConfig, appAddressSummary, appApiUrl, appFromUrl } from './app-address';

const ROOT = join(__dirname, '..', '..', '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);

    if (name === 'node_modules' || name.startsWith('.')) {
      return [];
    }

    if (statSync(path).isDirectory()) {
      return sources(path);
    }

    return /\.(ts|tsx|mjs)$/.test(name) && !/\.(spec|test)\.|\.d\.mts$/.test(name) ? [path] : [];
  });
}

describe('app addresses', () => {
  it('summarizes the mode for Settings', () => {
    expect(appAddressSummary({ APP_HOST_DOMAIN: 'apps.example.com' })).toEqual({
      mode: 'own',
      example: 'https://<app>.apps.example.com/',
    });
    expect(appAddressSummary({ APP_HOST_URL: 'https://host.example.com' })).toEqual({
      mode: 'shared',
      example: 'https://host.example.com/<app>/',
    });
    expect(appAddressSummary({})).toEqual({ mode: 'none', example: null });
  });

  it('builds and reads the same addresses in both modes', () => {
    for (const env of [{ APP_HOST_DOMAIN: 'apps.example.com' }, { APP_HOST_URL: 'https://host.example.com' }]) {
      const config = appAddressConfig(env);

      for (const appEnv of ['dev', 'prod'] as const) {
        const url = appAddress(config, 'orders', appEnv)!;
        expect(appFromUrl(config, url)).toEqual({ slug: 'orders', env: appEnv });
        expect(appApiUrl(config, 'orders', appEnv)).toBe(`${url}_api/`);
      }
    }
  });

  /*
   * Every app address comes from apphost/app-address.mjs. A hand-built
   * "/_dev/<slug>/" or "<slug>--dev." elsewhere would break in the other mode.
   */
  it('is the only place that builds app addresses', () => {
    const offenders = ['app', 'worker', 'apphost']
      .flatMap((dir) => sources(join(ROOT, dir)))
      .filter((path) => !path.endsWith(join('apphost', 'app-address.mjs')))
      .filter((path) => {
        const code = readFileSync(path, 'utf-8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/^\s*\/\/.*$/gm, '');

        return /[`'"]\/_dev\/|\/_dev\/\$\{|--dev\.|`\$\{[^}]*\}\/_dev\b|env\.APP_HOST_URL\b/.test(code);
      })
      .map((path) => relative(ROOT, path));

    expect(offenders).toEqual([]);
  });
});
