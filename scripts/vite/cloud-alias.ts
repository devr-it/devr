import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

/*
 * `@devr/cloud/*` points at app/cloud/ (Devr Cloud, the hosted service's own code)
 * when that folder is present, and at app/lib/cloud-absent/ otherwise. The
 * public Community tree ships without app/cloud/, and the same imports then
 * load small stand-ins, so it builds and runs exactly as before.
 * tsconfig.json lists both folders under the same path for the type checker.
 */

const root = new URL('../../', import.meta.url);

export function cloudFolder(): string {
  const cloud = fileURLToPath(new URL('app/cloud/', root));

  return existsSync(cloud) ? cloud : fileURLToPath(new URL('app/lib/cloud-absent/', root));
}

export function cloudAlias() {
  return [{ find: /^@devr\/cloud\//, replacement: cloudFolder() }];
}

/*
 * Files under app/cloud/public/ are served like public/ (same paths), but only
 * when the Cloud code is present: in dev from that folder, and in the build
 * copied into the browser output next to public/'s files. Without app/cloud/
 * there is nothing to serve.
 */

const MIME: Record<string, string> = { '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' };

function publicFiles(dir: string, base = dir): string[] {
  if (!existsSync(dir)) {
    return [];
  }

  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? publicFiles(path, base) : [relative(base, path).split(sep).join('/')];
  });
}

export function cloudPublicFiles(): Plugin {
  const dir = fileURLToPath(new URL('app/cloud/public/', root));

  return {
    name: 'devr:cloud-public-files',

    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = decodeURIComponent((request.url ?? '').split('?')[0]).replace(/^\/+/, '');

        if (!path || path.includes('..') || !publicFiles(dir).includes(path)) {
          next();
          return;
        }

        response.setHeader('Content-Type', MIME[extname(path)] ?? 'application/octet-stream');
        response.end(readFileSync(join(dir, path)));
      });
    },

    applyToEnvironment: (environment) => environment.name === 'client',

    generateBundle() {
      for (const fileName of publicFiles(dir)) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(join(dir, fileName)) });
      }
    },
  };
}
