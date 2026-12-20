import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/*
 * Gives browser code the Node globals some dependencies expect (Buffer,
 * process, global), using the shim packages that ship with
 * vite-plugin-node-polyfills, without running that plugin itself.
 *
 * Why not the stock plugin: its CommonJS shims refer to `module`, and the SSR
 * environment now runs inside workerd (through @cloudflare/vite-plugin) as
 * pure ESM, where `module` does not exist, so dev SSR crashed with
 * "module is not defined". The worker already gets real Node builtins from
 * the nodejs_compat flag, so this plugin only works on the client build.
 */

const SHIM_PACKAGE = 'vite-plugin-node-polyfills/shims';

/** Matches a bare Buffer / process / global identifier, but not `x.process` or `processing`. */
const USES_NODE_GLOBAL = /(^|[^\w.$])(Buffer|process|global)([^\w$]|$)/;

const SCRIPT_EXTENSION = /\.[cm]?[jt]sx?$/;

/** The only dependency known to read Node globals without importing them. */
const DEPENDENCY_NEEDING_GLOBALS = 'path-browserify';

const GLOBALS_PRELUDE = `import { Buffer as __devrBuffer } from '${SHIM_PACKAGE}/buffer';
import __devrProcess from '${SHIM_PACKAGE}/process';
globalThis.Buffer ??= __devrBuffer;
globalThis.process ??= __devrProcess;
globalThis.global ??= globalThis;`;

/*
 * Vite marks Node builtins as "externalized for browser compatibility" before
 * resolve.alias runs, so the swap must happen in resolveId. It must also be a
 * file path: a bare package id makes the dev server ask for
 * /@id/vite-plugin-node-polyfills/shims/buffer, which does not exist.
 */
function shimEntryFiles(): Map<string, string> {
  const resolveFromHere = createRequire(import.meta.url);
  const packageDir = dirname(dirname(resolveFromHere.resolve('vite-plugin-node-polyfills')));
  const entries = new Map<string, string>();

  for (const builtin of ['buffer', 'process']) {
    const file = join(packageDir, 'shims', builtin, 'dist', 'index.js');
    entries.set(builtin, file);
    entries.set(`node:${builtin}`, file);
  }

  return entries;
}

function wantsPrelude(id: string): boolean {
  // Virtual modules from the bundler (its runtime included) are what the shims are built on.
  if (id.startsWith('\0')) {
    return false;
  }

  if (id.includes('node_modules')) {
    return id.includes(DEPENDENCY_NEEDING_GLOBALS);
  }

  const [pathOnly] = id.split('?');

  return SCRIPT_EXTENSION.test(pathOnly);
}

export function browserPolyfills() {
  const shimFiles = shimEntryFiles();

  return {
    name: 'devr-browser-polyfills',
    enforce: 'pre',
    applyToEnvironment: (environment: { name: string }) => environment.name === 'client',
    resolveId: (source: string) => shimFiles.get(source) ?? null,
    transform(code: string, id: string) {
      if (!wantsPrelude(id) || !USES_NODE_GLOBAL.test(code)) {
        return null;
      }

      return { code: `${GLOBALS_PRELUDE}\n${code}`, map: null };
    },
  };
}
