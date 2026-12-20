import { existsSync } from 'node:fs';
import type { RouteConfig, RouteConfigEntry } from '@react-router/dev/routes';

/*
 * Devr Cloud's own pages and API (app/cloud/route-config.ts) when the Cloud
 * code is present. The public Community tree has no app/cloud/, so those
 * routes do not exist there at all. This file runs at build time in Node.
 */
const cloudConfig = new URL('./cloud/route-config.ts', import.meta.url);

const cloudRoutes: RouteConfigEntry[] = existsSync(cloudConfig)
  ? ((await import(/* @vite-ignore */ cloudConfig.href)) as { default: RouteConfigEntry[] }).default
  : [];

/** A route module in app/routes; its address is the file name with dots as slashes (`share.$token.tsx` → /share/:token). */
const route = (file: string, path = addressOf(file)): RouteConfigEntry => ({ file: `routes/${file}`, path });

function addressOf(file: string) {
  const name = file.replace(/\.tsx?$/, '');

  return `/${name.replaceAll('.', '/').replaceAll('$', ':')}`;
}

/** A second address for a module that already has one; React Router needs an id of its own for it. */
const alias = (id: string, file: string, path: string): RouteConfigEntry => ({ ...route(file, path), id });

const builder: RouteConfigEntry = {
  file: 'routes/_index.tsx',
  children: [
    { id: 'new-chat', file: 'routes/chat.tsx', index: true },
    { id: 'saved-chat', file: 'routes/chat.tsx', path: 'chat/:id' },
  ],
};

const pages = [
  route('app-signin.tsx'),
  route('apps.$slug.tsx'),
  route('apps.tsx'),
  route('auth.$provider.callback.tsx'),
  route('auth.$provider.ts'),
  route('design.tsx'),
  route('email.unsubscribe.tsx'),
  route('forgot.tsx'),
  route('git.tsx'),
  route('hub.studio.tsx'),
  route('hub.tsx'),
  route('invite.$token.tsx'),
  alias('library-redirect', 'library.redirect.ts', '/library'),
  alias('library-studio-redirect', 'library.redirect.ts', '/library/studio'),
  route('login.tsx'),
  route('logout.ts'),
  route('projects.tsx'),
  route('remix.$slug.tsx'),
  route('reset.$token.tsx'),
  route('settings.tsx', '/settings/:section?'),
  route('setup.tsx'),
  route('share.$token.tsx'),
  route('starter.tsx'),
  route('team.tsx'),
  route('webcontainer.connect.$id.tsx'),
  route('webcontainer.preview.$id.tsx'),
  route('welcome.tsx'),
  route('well-known.chrome-devtools.ts', '/.well-known/appspecific/com.chrome.devtools.json'),
  route('workspace-keys.tsx'),
];

const api = [
  route('api.account.identities.ts'),
  route('api.account.photo.ts'),
  route('api.account.security.ts'),
  route('api.account.ts'),
  route('api.activity.ts'),
  route('api.app-data.ts'),
  route('api.apps.ts'),
  route('api.brief.ts'),
  route('api.chat.ts'),
  route('api.check-env-key.ts'),
  route('api.checkpoints.ts'),
  route('api.configured-providers.ts'),
  route('api.email.ts'),
  route('api.enhancer.ts'),
  route('api.export-api-keys.ts'),
  route('api.git-proxy.$.ts', '/api/git-proxy/*'),
  route('api.github-template.ts'),
  route('api.health.ts'),
  route('api.help.ts'),
  route('api.hosting.ts'),
  route('api.hub.generate.ts'),
  route('api.hub.skill-pack.ts'),
  route('api.hub.studio.ts'),
  route('api.hub.ts'),
  route('api.infra.ts'),
  route('api.mcp-check.ts'),
  route('api.mcp-update-config.ts'),
  route('api.model-choices.ts'),
  route('api.my-keys.openrouter.ts'),
  route('api.my-keys.ts'),
  route('api.og.ts', '/api/og/:kind/:key'),
  route('api.palette.ts'),
  route('api.presence.ts'),
  route('api.qa-plan.ts'),
  route('api.sandbox.ts', '/api/sandbox/:project/*'),
  route('api.secrets.ts'),
  route('api.share.ts'),
  route('api.store.ts'),
  route('api.suggestions.ts'),
  route('api.team-config.ts'),
  route('api.telemetry.ts'),
  route('api.update.ts'),
  route('api.usage.ts'),
  route('api.web-search.ts'),
  route('api.workspace-keys.ts'),
  route('api.models.ts'),
  alias('provider-models', 'api.models.ts', '/api/models/:provider'),
];

/*
 * Listed here rather than discovered from the folder: the address of every page and endpoint can be read in one
 * place, and cross-org-routes.pg.spec.ts fails when one is added without an access test.
 */
export default [builder, ...pages, ...api, ...cloudRoutes] satisfies RouteConfig;
