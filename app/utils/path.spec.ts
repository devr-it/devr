import { posix } from 'node:path';
import * as fc from 'fast-check';
import * as vt from 'vitest';
import { path } from './path';

const { describe, expect, it } = vt;

/*
 * `path` is a browser-safe stand-in for Node's POSIX path module. The suite
 * pins concrete answers for the cases the app relies on, then checks that the
 * helper agrees with `node:path/posix` across generated inputs.
 */

const segment = fc.oneof(
  fc.constantFrom('.', '..', '', 'src', 'app', 'index.ts', '.env', 'a.b.c', 'dir'),
  fc.stringMatching(/^[a-zA-Z0-9_.-]{1,8}$/),
);

const pathString = fc
  .tuple(fc.boolean(), fc.array(segment, { maxLength: 6 }), fc.boolean())
  .map(([leadingSlash, parts, trailingSlash]) => {
    const body = parts.join('/');
    return `${leadingSlash ? '/' : ''}${body}${trailingSlash && body ? '/' : ''}`;
  });

describe('path', () => {
  describe('join cleans up separators and dot segments', () => {
    it.each([
      [['x', 'y', 'z'], 'x/y/z'],
      [['x/', '/y/', '/z'], 'x/y/z'],
      [['x', '', 'y'], 'x/y'],
      [['only'], 'only'],
      [['x', 'y', '..', 'z'], 'x/z'],
      [['x', '.', 'y'], 'x/y'],
      [['/workspace', 'pkg/lib/main.ts'], '/workspace/pkg/lib/main.ts'],
      [['/', '..', 'etc'], '/etc'],
      [['', ''], '.'],
    ])('join(%j) -> %s', (parts, expected) => {
      expect(path.join(...parts)).toBe(expected);
    });

    it('never leaves a doubled separator behind', () => {
      fc.assert(
        fc.property(fc.array(pathString, { minLength: 1, maxLength: 4 }), (parts) => {
          expect(path.join(...parts)).not.toContain('//');
        }),
      );
    });
  });

  /** Pinned answers for the one-argument helpers, as `[input, expected]`. */
  const singleArgument: Record<'dirname' | 'extname' | 'isAbsolute', Array<[string, string | boolean]>> = {
    dirname: [
      ['/srv/site/page.html', '/srv/site'],
      ['/srv/site/assets', '/srv/site'],
      ['page.html', '.'],
      ['/', '/'],
      ['/top', '/'],
      ['nested/leaf/', 'nested'],
    ],
    extname: [
      ['notes.md', '.md'],
      ['Makefile', ''],
      ['archive.tar.gz', '.gz'],
      ['.npmrc', ''],
      ['/deep/tree/view.jsx', '.jsx'],
      ['trailing.', '.'],
    ],
    isAbsolute: [
      ['/usr/bin', true],
      ['/', true],
      ['usr/bin', false],
      ['./here', false],
      ['../up', false],
      ['', false],
    ],
  };

  for (const [helper, examples] of Object.entries(singleArgument)) {
    const run = path[helper as keyof typeof singleArgument] as (p: string) => string | boolean;

    describe(`${helper} on known inputs`, () => {
      it.each(examples)('%j -> %j', (input, expected) => {
        expect(run(input)).toBe(expected);
      });
    });
  }

  describe('basename with and without a suffix', () => {
    it.each([
      ['/srv/site/page.html', undefined, 'page.html'],
      ['/srv/site/page.html', '.html', 'page'],
      ['page.html', undefined, 'page.html'],
      ['/srv/site/assets/', undefined, 'assets'],
      ['/srv/site/page.html', '.css', 'page.html'],
    ])('basename(%s, %s) -> %s', (input, ext, expected) => {
      expect(path.basename(input, ext)).toBe(expected);
    });
  });

  describe('relative between absolute paths', () => {
    it.each([
      ['/repo/spec', '/repo/lib', '../lib'],
      ['/repo', '/repo', ''],
      ['/m/n', '/m/n/o/p', 'o/p'],
      ['/w/proj/ui/widgets', '/w/proj/ui/helpers/fmt.ts', '../helpers/fmt.ts'],
    ])('relative(%s, %s) -> %j', (from, to, expected) => {
      expect(path.relative(from, to)).toBe(expected);
    });

    it('joining `from` with the relative result lands on `to`', () => {
      const absolute = pathString.map((p) => `/${p}`);
      fc.assert(
        fc.property(absolute, absolute, (from, to) => {
          const place = (p: string) => path.normalize(p).replace(/(.)\/$/, '$1');
          expect(place(path.join(from, path.relative(from, to)))).toBe(place(to));
        }),
      );
    });
  });

  describe('normalize collapses redundant parts', () => {
    it.each([
      ['p//q///r', 'p/q/r'],
      ['/p/q/../r/./s', '/p/r/s'],
      ['/p/q/r/', '/p/q/r/'],
      ['', '.'],
      ['../../x', '../../x'],
      ['/../x', '/x'],
    ])('normalize(%j) -> %j', (input, expected) => {
      expect(path.normalize(input)).toBe(expected);
    });

    it('is idempotent', () => {
      fc.assert(
        fc.property(pathString, (p) => {
          const once = path.normalize(p);
          expect(path.normalize(once)).toBe(once);
        }),
      );
    });
  });

  describe('parse and format', () => {
    it('splits a file path into its parts', () => {
      expect(path.parse('/srv/site/page.html')).toEqual({
        root: '/',
        dir: '/srv/site',
        base: 'page.html',
        ext: '.html',
        name: 'page',
      });
    });

    it('reports no extension for a directory-like path', () => {
      const parts = path.parse('/srv/site/assets');
      expect(parts.ext).toBe('');
      expect(parts.name).toBe('assets');
      expect(parts.base).toBe('assets');
    });

    it('parses the root itself', () => {
      const parts = path.parse('/');
      expect(parts.root).toBe('/');
      expect(parts.dir).toBe('/');
      expect(parts.base).toBe('');
    });

    it('formats a full set of parts', () => {
      expect(path.format({ root: '/', dir: '/srv/site', base: 'page.html', ext: '.html', name: 'page' })).toBe(
        '/srv/site/page.html',
      );
    });

    it('formats a bare file name when dir and root are empty', () => {
      expect(path.format({ root: '', dir: '', base: 'page.html', ext: '.html', name: 'page' })).toBe('page.html');
    });

    it('format(parse(p)) round-trips normalized paths without trailing slashes', () => {
      fc.assert(
        fc.property(pathString, (p) => {
          const normalized = path.normalize(p).replace(/(.)\/$/, '$1');
          fc.pre(normalized !== '.' && normalized !== '/' && !normalized.endsWith('/..') && normalized !== '..');
          expect(path.format(path.parse(normalized))).toBe(normalized);
        }),
      );
    });
  });

  describe('agreement with node:path posix', () => {
    it('matches for single-argument helpers', () => {
      fc.assert(
        fc.property(pathString, (p) => {
          expect(path.dirname(p)).toBe(posix.dirname(p));
          expect(path.basename(p)).toBe(posix.basename(p));
          expect(path.extname(p)).toBe(posix.extname(p));
          expect(path.isAbsolute(p)).toBe(posix.isAbsolute(p));
          expect(path.normalize(p)).toBe(posix.normalize(p));
          expect(path.parse(p)).toEqual(posix.parse(p));
        }),
      );
    });

    it('matches for join and relative', () => {
      fc.assert(
        fc.property(fc.array(pathString, { minLength: 1, maxLength: 4 }), pathString, pathString, (parts, a, b) => {
          expect(path.join(...parts)).toBe(posix.join(...parts));
          expect(path.relative(`/${a}`, `/${b}`)).toBe(posix.relative(`/${a}`, `/${b}`));
        }),
      );
    });
  });

  describe('typical workspace usage', () => {
    const file = '/home/dev/app/src/views/Card.tsx';

    it('decomposes a source file path', () => {
      expect(path.dirname(file)).toBe('/home/dev/app/src/views');
      expect(path.basename(file)).toBe('Card.tsx');
      expect(path.extname(file)).toBe('.tsx');
      expect(path.basename(file, path.extname(file))).toBe('Card');
    });

    it('builds and relates paths inside a project', () => {
      expect(path.join('/home/dev/app', 'src/views/Card.tsx')).toBe(file);
      expect(path.relative('/home/dev/app/src/views', '/home/dev/app/src/lib/date.ts')).toBe('../lib/date.ts');
    });
  });
});
