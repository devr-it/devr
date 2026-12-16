import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import fc from 'fast-check';
import { build, type Rolldown } from 'vite';
import { describe, expect, it } from 'vitest';
import { browserPolyfills } from './browser-polyfills';

const plugin = browserPolyfills();
const USES_PROCESS = 'export const env = process.env.NODE_ENV;';

const injected = (code: string, id: string) => plugin.transform(code, id)?.code;

describe('plugin identity', () => {
  it('runs before other plugins under its own name', () => {
    expect(plugin).toMatchObject({ name: 'devr-browser-polyfills', enforce: 'pre' });
  });

  it.each([
    ['client', true],
    ['ssr', false],
    ['worker', false],
  ])('applies to the %s environment: %s', (name, applies) => {
    expect(plugin.applyToEnvironment({ name })).toBe(applies);
  });
});

describe('resolveId', () => {
  it.each(['buffer', 'node:buffer', 'process', 'node:process'])('maps %s to an absolute shim file', (specifier) => {
    const resolved = plugin.resolveId(specifier);
    const name = specifier.replace('node:', '');

    expect(resolved).not.toBeNull();
    expect(isAbsolute(resolved!)).toBe(true);
    expect(resolved!.replaceAll('\\', '/')).toMatch(new RegExp(`/shims/${name}/dist/index\\.js$`));
  });

  it('maps the prefixed and bare spellings to the same file', () => {
    expect(plugin.resolveId('node:buffer')).toBe(plugin.resolveId('buffer'));
    expect(plugin.resolveId('node:process')).toBe(plugin.resolveId('process'));
  });

  it.each(['path', 'node:fs', 'react', './buffer'])('leaves %s alone', (specifier) => {
    expect(plugin.resolveId(specifier)).toBeNull();
  });
});

describe('transform', () => {
  it('prepends the shim imports and global assignments to app source that uses a global', () => {
    const code = injected(USES_PROCESS, '/app/src/env.ts')!;
    const [head] = code.split(USES_PROCESS);

    expect(code.endsWith(USES_PROCESS)).toBe(true);
    expect(head).toContain("from 'vite-plugin-node-polyfills/shims/buffer'");
    expect(head).toContain("from 'vite-plugin-node-polyfills/shims/process'");
    expect(head).toContain('globalThis.Buffer ??= __devrBuffer');
    expect(head).toContain('globalThis.process ??= __devrProcess');
    expect(head).toContain('globalThis.global ??= globalThis');
  });

  it('returns no source map', () => {
    expect(plugin.transform(USES_PROCESS, '/app/a.js')).toEqual({ code: expect.any(String), map: null });
  });

  it.each([
    ['Buffer', 'Buffer.from("x")'],
    ['process', 'if (process) {}'],
    ['global', 'const g = global;'],
    ['a global at the start of the file', 'global.x = 1;'],
  ])('injects for code that mentions %s', (_label, code) => {
    expect(injected(code, '/app/x.ts')).toBeDefined();
  });

  it.each([
    ['a property access', 'const x = env.process;'],
    ['a longer identifier', 'const processing = 1; const globalStyles = {}; const BufferView = 2;'],
    ['a $-suffixed identifier', 'const process$ = 1;'],
    ['no global at all', 'export const a = 1;'],
  ])('skips code with only %s', (_label, code) => {
    expect(plugin.transform(code, '/app/x.ts')).toBeNull();
  });

  it.each(['js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx'])('handles .%s app files', (extension) => {
    expect(injected(USES_PROCESS, `/app/file.${extension}`)).toBeDefined();
  });

  it.each(['/app/style.css', '/app/page.html', '/app/data.json', '/app/logo.svg'])('skips non-script file %s', (id) => {
    expect(plugin.transform(USES_PROCESS, id)).toBeNull();
  });

  it('looks at the extension before any query string', () => {
    expect(injected(USES_PROCESS, '/app/a.ts?import&v=123')).toBeDefined();
    expect(plugin.transform(USES_PROCESS, '/app/a.css?inline')).toBeNull();
  });

  it('skips dependencies other than path-browserify', () => {
    expect(plugin.transform(USES_PROCESS, '/repo/node_modules/some-lib/index.js')).toBeNull();
  });

  it('never touches bundler-generated virtual modules, which the shims themselves rely on', () => {
    for (const id of ['\0rolldown/runtime.js', '\0vite/preload-helper.js', '\0commonjsHelpers.js']) {
      expect(plugin.transform('export const global = globalThis; Buffer; process;', id)).toBeNull();
    }
  });

  it('property: path-browserify gets the globals wherever it is installed, with or without a query', () => {
    const segment = fc.stringMatching(/^[a-z][a-z0-9_-]{0,15}$/);

    fc.assert(
      fc.property(
        fc.array(segment, { minLength: 1, maxLength: 3 }),
        fc.constantFrom('js', 'mjs', 'cjs'),
        fc.option(fc.stringMatching(/^[a-z0-9=&]{1,10}$/), { nil: undefined }),
        (folders, extension, query) => {
          const id = `/${folders.join('/')}/node_modules/path-browserify/index.${extension}${query ? `?${query}` : ''}`;
          const code = injected('module.exports = process.cwd();', id);

          expect(code).toContain('globalThis.process ??= __devrProcess');
          expect(code?.endsWith('module.exports = process.cwd();')).toBe(true);
        },
      ),
    );
  });

  it('property: injecting is all-or-nothing and never changes the original code', () => {
    fc.assert(
      fc.property(fc.string(), (code) => {
        const result = plugin.transform(code, '/app/any.ts');

        if (result) {
          expect(result.code.endsWith(`\n${code}`)).toBe(true);
        }
      }),
    );
  });
});

describe('a production bundle', () => {
  /*
   * Builds one virtual entry with the plugin into a scratch folder, with the
   * shims split into a chunk of their own the way the app build splits them,
   * then loads the entry chunk from disk.
   */
  async function buildAndLoad(source: string) {
    const outDir = await mkdtemp(join(tmpdir(), 'devr-shims-'));

    const entryPlugin = {
      name: 'virtual-entry',
      resolveId: (id: string) => (id === 'virtual:entry' ? '/virtual-entry.ts' : null),
      load: (id: string) => (id === '/virtual-entry.ts' ? source : null),
    };

    try {
      const built = await build({
        configFile: false,
        logLevel: 'silent',
        plugins: [browserPolyfills(), entryPlugin],
        build: {
          outDir,
          emptyOutDir: false,
          minify: false,
          target: 'esnext',
          rolldownOptions: {
            input: 'virtual:entry',

            // Keep the entry's exports so the test can read them.
            preserveEntrySignatures: 'allow-extension',
            output: {
              entryFileNames: 'main.mjs',
              chunkFileNames: 'chunk-[hash].mjs',
              codeSplitting: {
                groups: [{ name: 'shims', test: /shims\/(buffer|process)/, includeDependenciesRecursively: false }],
              },
            },
          },
        },
      });

      const outputs = (Array.isArray(built) ? built : [built]) as Rolldown.RolldownOutput[];
      const chunks = outputs[0].output;
      const entry = await import(/* @vite-ignore */ pathToFileURL(join(outDir, 'main.mjs')).href);

      return { chunks, entry };
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }

  it('initialises Buffer even when the shims sit in a separate chunk from the bundler runtime', async () => {
    const { chunks, entry } = await buildAndLoad(
      'import React from "react";\n' +
        'const node = React.createElement("b", null, Buffer.from("devr shims").toString("hex"));\n' +
        'export const hex = node.props.children;',
    );

    expect(chunks.filter((chunk) => chunk.type === 'chunk' && chunk.isEntry)).toHaveLength(1);
    expect(chunks.some((chunk) => chunk.fileName !== 'main.mjs' && chunk.type === 'chunk')).toBe(true);
    expect(entry.hex).toBe(Buffer.from('devr shims').toString('hex'));
  }, 60_000);
});
