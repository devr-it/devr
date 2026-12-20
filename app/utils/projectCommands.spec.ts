/*
 * Detection of install/start commands. Message building and tag escaping
 * have their own suite (projectCommands.messages.spec.ts).
 */
import * as fc from 'fast-check';
import { it, expect, describe, vi } from 'vitest';
import { detectProjectCommands as detect } from './projectCommands';

type Pm = 'npm' | 'pnpm' | 'yarn' | 'bun';

const installFor: Record<Pm, string> = {
  npm: ['npm install', '--no-audit', '--no-fund'].join(' '),
  pnpm: ['pnpm install', '--no-frozen-lockfile'].join(' '),
  yarn: ['yarn install', '--non-interactive'].join(' '),
  bun: 'bun install',
};

const at = (path: string, content = '') => ({ path, content });

const pkg = (json: Record<string, unknown>, dir = '') =>
  at(dir ? `${dir}/package.json` : 'package.json', JSON.stringify(json));

const nothing = { type: '', followupMessage: '' };

describe('detect (project commands)', () => {
  describe('nothing to run', () => {
    it('for an empty file list', async () => {
      expect(await detect([])).toEqual(nothing);
    });

    it('for files that are neither a package nor a web page', async () => {
      expect(await detect([at('notes.txt', 'hello'), at('lib/tool.go')])).toEqual(nothing);
    });

    it('for a package.json that does not parse, without throwing', async () => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      try {
        expect(await detect([at('package.json', '{ "name": ')])).toEqual(nothing);
      } finally {
        quiet.mockRestore();
      }
    });

    it('returns an object the caller may change without affecting later calls', async () => {
      const result = await detect([at('x.txt')]);
      result.followupMessage = 'changed';
      result.type = 'changed';

      expect(await detect([at('x.txt')])).toEqual(nothing);
    });
  });

  describe('static pages', () => {
    it('serve a top-level index.html without any install', async () => {
      expect(await detect([at('index.html', '<b>x</b>')])).toEqual({
        ...nothing,
        type: 'Static',
        startCommand: 'npx --yes serve',
      });
    });

    it('serve from the folder of the least nested index.html', async () => {
      const found = await detect([at('a/b/c/index.html'), at('site/index.html'), at('x/y/index.html')]);

      expect(found.startCommand).toBe('cd "site" && npx --yes serve');
      expect(found.setupCommand).toBeUndefined();
    });

    it('lose to a package.json when both are present', async () => {
      expect((await detect([at('index.html'), pkg({ scripts: { start: 'node s.js' } })])).type).toBe('Node.js');
    });
  });

  describe('node packages', () => {
    it('install with npm and run dev by default', async () => {
      expect(await detect([pkg({ scripts: { dev: 'next dev' } })])).toEqual({
        ...nothing,
        type: 'Node.js',
        setupCommand: installFor.npm,
        startCommand: ['npm', 'run', 'dev'].join(' '),
      });
    });

    it.each([
      [{ preview: 'p', start: 's', dev: 'd' }, 'dev'],
      [{ preview: 'p', start: 's' }, 'start'],
      [{ build: 'b', preview: 'p' }, 'preview'],
    ])('choose the preferred start script from %j', async (scripts, chosen) => {
      expect((await detect([pkg({ scripts })])).startCommand).toBe(`npm run ${chosen}`);
    });

    it('install but leave the start empty when no start-like script exists', async () => {
      const found = await detect([pkg({ scripts: { test: 'vitest', build: 'tsc' } })]);

      expect(found.setupCommand).toBe(installFor.npm);
      expect(found.startCommand).toBeUndefined();
      expect(found.followupMessage).toBe('');
    });

    it('skip non-string scripts', async () => {
      expect((await detect([pkg({ scripts: { dev: false, start: 'node .' } })])).startCommand).toBe('npm run start');
    });

    it('tolerate a scripts field that is not an object', async () => {
      expect((await detect([pkg({ scripts: ['dev'] as unknown as string })])).startCommand).toBeUndefined();
      expect((await detect([pkg({ scripts: 'dev' })])).startCommand).toBeUndefined();
    });

    it('treat a package.json holding JSON null as empty', async () => {
      const found = await detect([at('package.json', 'null')]);

      expect(found.setupCommand).toBe(installFor.npm);
      expect(found.startCommand).toBeUndefined();
    });

    it.each<[string, Pm]>([
      ['pnpm-lock.yaml', 'pnpm'],
      ['yarn.lock', 'yarn'],
      ['bun.lockb', 'bun'],
      ['bun.lock', 'bun'],
      ['package-lock.json', 'npm'],
      ['npm-shrinkwrap.json', 'npm'],
    ])('read the manager from a %s next to the package', async (lockName, pm) => {
      const found = await detect([at(lockName), pkg({ scripts: { dev: 'x' } })]);

      expect(found.setupCommand).toBe(installFor[pm]);
      expect(found.startCommand).toBe(`${pm} run dev`);
    });

    it('prefer the packageManager field to any lockfile', async () => {
      const found = await detect([pkg({ packageManager: 'yarn@4.0.2', scripts: { preview: 'x' } }), at('bun.lock')]);

      expect(found.setupCommand).toBe(installFor.yarn);
      expect(found.startCommand).toBe('yarn run preview');
    });

    it('fall back to the lockfile for an unrecognised packageManager', async () => {
      expect((await detect([pkg({ packageManager: 'volta@1' }), at('bun.lockb')])).setupCommand).toBe(installFor.bun);
    });

    it('pick pnpm when pnpm and yarn lockfiles are both present', async () => {
      expect((await detect([at('yarn.lock'), at('pnpm-lock.yaml'), pkg({})])).setupCommand).toBe(installFor.pnpm);
    });

    it('ignore lockfiles that live in a different folder', async () => {
      expect((await detect([pkg({}), at('scripts/yarn.lock')])).setupCommand).toBe(installFor.npm);
    });
  });

  describe('packages below the root', () => {
    it('change into the folder for both install and start', async () => {
      const found = await detect([
        pkg({ packageManager: 'pnpm@9.1.0', scripts: { dev: 'astro dev' } }, 'web/front'),
        at('web/front/pnpm-lock.yaml'),
      ]);

      expect(found.setupCommand).toBe(`cd "web/front" && ${installFor.pnpm}`);
      expect(found.startCommand).toBe('cd "web/front" && pnpm run dev');
    });

    it('escape quotes in the folder name', async () => {
      const found = await detect([pkg({ scripts: { start: 'x' } }, 'the "best" app')]);

      expect(found.setupCommand).toBe(`cd "the \\"best\\" app" && ${installFor.npm}`);
    });

    it('use the least nested package.json', async () => {
      const found = await detect([pkg({ scripts: { dev: 'x' } }, 'p/q/r'), pkg({ scripts: { preview: 'x' } }, 'k')]);

      expect(found.startCommand).toBe('cd "k" && npm run preview');
    });

    it('break a depth tie by list order', async () => {
      const found = await detect([pkg({ scripts: { start: 'x' } }, 'left'), pkg({ scripts: { dev: 'x' } }, 'right')]);

      expect(found.startCommand).toBe('cd "left" && npm run start');
    });

    it('derive commands from the chosen package only, regardless of order and other packages', async () => {
      const pmAndLock = fc.constantFrom<[Pm, string]>(
        ['npm', 'package-lock.json'],
        ['pnpm', 'pnpm-lock.yaml'],
        ['yarn', 'yarn.lock'],
        ['bun', 'bun.lockb'],
      );

      const dirName = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);

      await fc.assert(
        fc.asyncProperty(
          pmAndLock,
          fc.constantFrom('dev', 'start', 'preview'),
          dirName,
          fc.boolean(),
          async ([pm, lock], script, dir, flip) => {
            const list = [
              pkg({ scripts: { [script]: 'go' } }, dir),
              at(`${dir}/${lock}`),
              pkg({ packageManager: 'yarn@1', scripts: { start: 'other' } }, 'nested/more/deep'),
              at('nested/more/deep/yarn.lock'),
            ];

            const found = await detect(flip ? [...list].reverse() : list);

            expect(found.setupCommand).toBe(`cd "${dir}" && ${installFor[pm]}`);
            expect(found.startCommand).toBe(`cd "${dir}" && ${pm} run ${script}`);
          },
        ),
      );
    });
  });
});
