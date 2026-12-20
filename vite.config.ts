/*
 * Vite configuration for the Devr studio.
 *
 * The app is a React Router SSR app. In dev and in the build, the server half
 * runs inside workerd through @cloudflare/vite-plugin (the `ssr` environment);
 * the browser half is the `client` environment. Tests do not load this file;
 * they are configured in vitest.config.ts.
 */
import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import * as cloudflarePlugin from '@cloudflare/vite-plugin';
import * as reactRouterDev from '@react-router/dev/vite';
import * as envFiles from 'dotenv';
import unoPlugin from 'unocss/vite';
import { defineConfig, type Plugin } from 'vite';
import * as cssModules from 'vite-plugin-optimize-css-modules';
import * as polyfills from './scripts/vite/browser-polyfills.ts';
import * as cloudBuild from './scripts/vite/cloud-alias.ts';

/* ------------------------------------------------------------------------ */
/* Environment                                                               */
/* ------------------------------------------------------------------------ */

/*
 * Miniflare otherwise fetches Request.cf data from Cloudflare on start-up; when
 * that is slow every dev request logs a timeout. Local dev does not need it.
 */
if (process.env.CLOUDFLARE_CF_FETCH_ENABLED === undefined) {
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';
}

// .env.local wins over .env; values already in the environment win over both.
envFiles.config({ quiet: true, path: ['.env.local', '.env'] });

/** Prefixes of environment variables that are exposed to browser code. */
const PUBLIC_ENV_PREFIXES = [
  'VITE_',

  // Self-hosted model servers: the browser lists their models directly.
  ...['OPENAI_LIKE_API_BASE_URL', 'OPENAI_LIKE_API_MODELS'],
  ...['OLLAMA', 'LMSTUDIO'].map((server) => `${server}_API_BASE_URL`),
];

/* ------------------------------------------------------------------------ */
/* Build identity (shown in Settings > Help)                                 */
/* ------------------------------------------------------------------------ */

const COMMIT_SHA = /^[0-9a-f]{7,40}$/i;

/**
 * The commit this build came from, shortened to 12 characters. Container
 * builds have no .git folder, so a commit handed in by CI (DEVR_COMMIT) or by
 * the hosting platform is preferred; git is the fallback.
 */
function resolveCommit(): string {
  const candidates = [process.env.DEVR_COMMIT, process.env.RAILWAY_GIT_COMMIT_SHA, process.env.GITHUB_SHA];
  const provided = candidates.find((sha): sha is string => Boolean(sha && COMMIT_SHA.test(sha)));

  if (provided) {
    return provided.slice(0, 12);
  }

  try {
    const output = childProcess.execSync('git rev-parse --short=12 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] });
    return output.toString().trim();
  } catch {
    return 'unknown';
  }
}

function readPackageVersion(): string {
  const manifest = fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8');
  return (JSON.parse(manifest) as { version: string }).version;
}

/* ------------------------------------------------------------------------ */
/* `vite preview` host allow-list                                            */
/* ------------------------------------------------------------------------ */

/*
 * Production is served by `vite preview` (see the Dockerfile), which refuses
 * requests whose Host header it does not know. Accept the platform's public
 * domain, PUBLIC_HOST and anything in the comma-separated ALLOWED_HOSTS. Each
 * may be written as a bare name or a full address. Railway's health check calls
 * with a name of its own.
 */
function previewHosts(): string[] | undefined {
  const hosts = [
    process.env.RAILWAY_PUBLIC_DOMAIN,
    process.env.RAILWAY_ENVIRONMENT_ID && 'healthcheck.railway.app',
    process.env.PUBLIC_HOST,
    ...(process.env.ALLOWED_HOSTS ?? '').split(','),
  ]
    .map((host) => (host?.trim() ?? '').replace(/^https?:\/\//i, '').replace(/(:\d+)?(\/.*)?$/, ''))
    .filter((host) => host.length > 0);

  return hosts.length ? hosts : undefined;
}

/* ------------------------------------------------------------------------ */
/* Output chunks                                                             */
/* ------------------------------------------------------------------------ */

/*
 * Large, rarely-changing libraries get their own chunks so a deploy that only
 * touches app code keeps them cached. Matched on the package path after the
 * last `node_modules/`, so pnpm's nested store layout is handled.
 */
const VENDOR_CHUNKS: Array<[chunk: string, packagePrefixes: string[]]> = [
  ['react-vendor', ['react/', 'react-dom/', 'react-router/']],
  ['ai-vendor', ['@ai-sdk/', 'ai/']],
  ['ui-vendor', ['@radix-ui/', 'framer-motion/']],
  ['editor', ['@codemirror/']],
  ['terminal', ['@xterm/']],
];

function vendorChunkFor(moduleId: string): string | undefined {
  const marker = '/node_modules/';
  const at = moduleId.lastIndexOf(marker);

  if (at === -1) {
    return undefined;
  }

  const packagePath = moduleId.slice(at + marker.length);
  const match = VENDOR_CHUNKS.find(([, prefixes]) => prefixes.some((prefix) => packagePath.startsWith(prefix)));

  return match?.[0];
}

/* ------------------------------------------------------------------------ */
/* Dependency pre-bundling                                                   */
/* ------------------------------------------------------------------------ */

/*
 * Pre-bundled up front so the first page load does not discover them late and
 * force a re-optimisation (which shows up as 504 "Outdated Optimize Dep").
 */
/** `pkg` itself (when `withRoot`) plus `pkg/<sub>` for each subpath. */
const entries = (pkg: string, subpaths: string[], withRoot = true) => [
  ...(withRoot ? [pkg] : []),
  ...subpaths.map((sub) => `${pkg}/${sub}`),
];

/** The MCP SDK files the browser loads (client, in-memory transport, server). */
const MCP_SDK_ENTRIES = ['client/index.js', 'inMemory.js', 'server/mcp.js'];

const PREBUNDLED = {
  react: [
    ...entries('react', ['jsx-runtime', 'jsx-dev-runtime']),
    ...entries('react-dom', ['client']),
    ...entries('react-router', ['dom']),
    ...entries('remix-utils', ['client-only'], false),
  ],
  state: ['@nanostores/react', 'nanostores', 'zustand'],
  ai: ['ai', '@ai-sdk/react', ...entries('@modelcontextprotocol/sdk', MCP_SDK_ENTRIES, false), 'zod'],
  ui: [
    ...['framer-motion', 'class-variance-authority', 'lucide-react'],
    ...['toastify', 'resizable-panels', 'window', 'qrcode-logo'].map((name) => `react-${name}`),
    ...entries('react-icons', ['bi', 'bs', 'fa', 'si', 'tb'], false),
    ...[
      'checkbox',
      'collapsible',
      'context-menu',
      'dialog',
      'dropdown-menu',
      'label',
      'popover',
      'scroll-area',
      'switch',
      'tabs',
      'tooltip',
    ].map((name) => `@radix-ui/react-${name}`),
  ],

  // Imported by code that transforms inject, which the dependency scanner misses.
  injected: ['@octokit/rest', 'vite-plugin-node-polyfills/shims/buffer', 'vite-plugin-node-polyfills/shims/process'],
  markdown: ['react-markdown', 'remark-gfm', 'rehype-raw', 'rehype-sanitize', 'dompurify', 'unist-util-visit', 'shiki'],
  editor: [
    ...['autocomplete', 'commands', 'language', 'search', 'state', 'view'].map((name) => `@codemirror/${name}`),
    ...['cpp', 'css', 'html', 'javascript', 'json', 'markdown', 'python', 'sass', 'vue', 'wast'].map(
      (lang) => `@codemirror/lang-${lang}`,
    ),
    '@uiw/codemirror-theme-vscode',
    ...entries('prettier', ['standalone', ...['babel', 'estree', 'typescript'].map((p) => `plugins/${p}`)], false),
  ],
  terminal: ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-web-links'],
  runtime: ['@webcontainer/api', '@bjorn3/browser_wasi_shim'],
  files: [
    ...['diff', 'jszip', 'file-saver', 'path-browserify'],
    ...entries('isomorphic-git', ['http/web']),
    ...['istextorbinary', 'ignore', 'jspdf'],
  ],
  misc: ['date-fns', 'js-cookie', 'chalk'],
};

/* ------------------------------------------------------------------------ */
/* Dev-only guard                                                            */
/* ------------------------------------------------------------------------ */

const BROKEN_CHROME_MAJOR = 129;

/**
 * Chrome 129 cannot load Vite's dev modules reliably. Rather than a blank
 * page, dev requests from it get a short explanation. Builds are unaffected.
 */
function chrome129Notice(): Plugin {
  return {
    name: 'devr:chrome-129-notice',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const major = request.headers['user-agent']?.match(/Chrom(?:e|ium)\/(\d+)\./)?.[1];

        if (major && Number(major) === BROKEN_CHROME_MAJOR) {
          response.setHeader('content-type', 'text/html');
          response.end(
            '<body><h1>This browser version is not supported in development.</h1>' +
              '<p>Chrome 129 has a bug loading JavaScript modules from the Vite dev server. ' +
              'Use Chrome Canary or another browser for local development.</p>' +
              '<p>Production builds (<code>pnpm run build</code>, <code>pnpm run start</code>) are not affected.</p></body>',
          );

          return;
        }

        next();
      });
    },
  };
}

/* ------------------------------------------------------------------------ */
/* Config                                                                    */
/* ------------------------------------------------------------------------ */

const asLiteral = (value: unknown) => JSON.stringify(value);

const BROWSER_CWD = '() => "/"';

const DEV_HEADERS = { 'Cross-Origin-Embedder-Policy': 'credentialless' };

/** The files on the first page's path, transformed before anyone asks. */
const WARM_FILES = [
  'root.tsx',
  'routes/_index.tsx',
  ...['Chat.client.tsx', 'BaseChat.tsx'].map((f) => `components/chat/${f}`),
];

const CHUNK_WARNING_KB = 1000;

export default defineConfig(({ mode }) => {
  const isTest = mode === 'test';

  return {
    envPrefix: PUBLIC_ENV_PREFIXES,

    define: {
      'process.env.NODE_ENV': asLiteral(process.env.NODE_ENV),
      __APP_VERSION: asLiteral(readPackageVersion()),
      __COMMIT_HASH: asLiteral(resolveCommit()),

      // path-browserify calls process.cwd(); give the browser a fixed root.
      'process.cwd': BROWSER_CWD,
    },

    // Path aliases come from tsconfig; app/cloud/ resolves to Devr Cloud code or its Community stand-ins.
    resolve: { tsconfigPaths: true, alias: cloudBuild.cloudAlias() },

    plugins: [
      /*
       * Buffer/process/global shims, for the browser only. The worker gets real
       * Node builtins from `nodejs_compat` (wrangler.jsonc), and the usual
       * vite-plugin-node-polyfills cannot be used because its CommonJS shims
       * break inside workerd. See scripts/vite/browser-polyfills.ts.
       */
      polyfills.browserPolyfills(),
      !isTest && cloudflarePlugin.cloudflare({ viteEnvironment: { name: 'ssr' } }),
      !isTest && reactRouterDev.reactRouter(),
      unoPlugin(),
      cloudBuild.cloudPublicFiles(),
      chrome129Notice(),
      mode === 'production' && cssModules.optimizeCssModules({ apply: 'build' }),
    ],

    server: {
      // Matches the document's embedder policy so worker scripts may load.
      headers: DEV_HEADERS,
      hmr: { overlay: true },

      // Transform the entry path ahead of the first request.
      warmup: { clientFiles: WARM_FILES.map((file) => `./app/${file}`) },
    },

    preview: {
      allowedHosts: previewHosts(),
    },

    optimizeDeps: {
      include: Object.values(PREBUNDLED).flat(),
    },

    build: {
      target: 'esnext',
      cssCodeSplit: true,

      // The vendor chunks below are large by nature; warn only past 1 MB.
      chunkSizeWarningLimit: CHUNK_WARNING_KB,
      rollupOptions: {
        output: {
          manualChunks: vendorChunkFor,
        },
      },
    },

    /*
     * The server build needs the client's manifest file. The Cloudflare plugin
     * builds both at once and does not ask for it, so it is asked for here.
     */
    environments: { client: { build: { manifest: true } } },
  };
});
