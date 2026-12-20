// Bundles main, preloads and the local pages into dist/ with esbuild, and copies HTML, CSS and the logo.
import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
const src = (...p) => path.join(root, 'src', ...p);
const production = process.env.NODE_ENV !== 'development';

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const common = { bundle: true, sourcemap: production ? false : 'inline', minify: false, logLevel: 'warning', legalComments: 'none' };

// Main process: Node, CommonJS. electron and electron-updater stay external (electron-updater ships in the app).
await build({
  ...common,
  entryPoints: { main: src('main', 'index.ts') },
  outdir: out,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'electron-updater'],
});

// Sandboxed preloads: a single file each, may only require('electron').
await build({
  ...common,
  entryPoints: {
    'preload-studio': src('preload', 'studio.ts'),
    'preload-setup': src('preload', 'setup.ts'),
    'preload-titlebar': src('preload', 'titlebar.ts'),
  },
  outdir: out,
  platform: 'node',
  format: 'cjs',
  target: 'chrome140',
  external: ['electron'],
});

// Local pages: browser IIFEs.
for (const page of ['welcome', 'titlebar', 'offline']) {
  await build({
    ...common,
    entryPoints: [src(page, `${page}.ts`)],
    outfile: path.join(out, page, `${page}.js`),
    platform: 'browser',
    format: 'iife',
    target: 'chrome140',
  });
  await cp(src(page), path.join(out, page), { recursive: true, filter: (f) => !f.endsWith('.ts') });
}

await cp(src('shared', 'tokens.css'), path.join(out, 'tokens.css'));
await cp(path.join(root, 'assets', 'logo.svg'), path.join(out, 'logo.svg'));

console.log('Built dist/');
