#!/usr/bin/env node
/*
 * Bundle the starter templates in templates/ into one JSON file the server
 * serves directly, so new projects never depend on GitHub being reachable.
 * Run after editing anything in templates/: pnpm run templates:build
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('../templates/', import.meta.url).pathname;
const out = new URL('../app/lib/.server/starter-templates.json', import.meta.url).pathname;
const skip = new Set(['node_modules', '.git', 'package-lock.json']);

function walk(dir, files = []) {
  for (const name of readdirSync(dir).sort()) {
    if (skip.has(name) || name === '.DS_Store') {
      continue;
    }

    const path = join(dir, name);

    if (statSync(path).isDirectory()) {
      walk(path, files);
    } else {
      files.push(path);
    }
  }

  return files;
}

const bundle = {};

for (const template of readdirSync(root).sort()) {
  if (!statSync(join(root, template)).isDirectory()) {
    continue;
  }

  bundle[template] = walk(join(root, template)).map((path) => {
    const bytes = readFileSync(path);

    if (bytes.includes(0)) {
      throw new Error(`Binary file in a starter template is not supported: ${path}`);
    }

    const rel = relative(join(root, template), path);

    return { name: rel.split('/').pop(), path: rel, content: bytes.toString('utf8') };
  });
}

writeFileSync(out, `${JSON.stringify(bundle)}\n`);
console.log(`Bundled ${Object.keys(bundle).length} starter templates into ${relative(process.cwd(), out)}`);
