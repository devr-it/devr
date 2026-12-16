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

/*
 * React Router's file-route helper currently pulls CommonJS lodash modules into
 * its ESM config runner, which prevents the dev server from starting. Keep the
 * same flat route URLs in a plain config until the upstream loader handles
 * those dependencies correctly.
 */
export default [
  {
    file: 'routes/_index.tsx',
    children: [
      { file: 'routes/chat-home.tsx', index: true },
      { file: 'routes/chat.$id.tsx', path: 'chat/:id' },
    ],
  },
  { file: 'routes/git.tsx', path: '/git' },
  { file: 'routes/login.tsx', path: '/login' },
  { file: 'routes/welcome.tsx', path: '/welcome' },
  { file: 'routes/setup.tsx', path: '/setup' },
  { file: 'routes/workspace-keys.tsx', path: '/workspace-keys' },
  { file: 'routes/api.workspace-keys.ts', path: '/api/workspace-keys' },
  { file: 'routes/api.my-keys.ts', path: '/api/my-keys' },
  { file: 'routes/api.my-keys.openrouter.ts', path: '/api/my-keys/openrouter' },
  { file: 'routes/app-signin.tsx', path: '/app-signin' },
  { file: 'routes/logout.ts', path: '/logout' },
  { file: 'routes/invite.$token.tsx', path: '/invite/:token' },
  { file: 'routes/reset.$token.tsx', path: '/reset/:token' },
  { file: 'routes/forgot.tsx', path: '/forgot' },
  { file: 'routes/auth.$provider.ts', path: '/auth/:provider' },
  { file: 'routes/auth.$provider.callback.tsx', path: '/auth/:provider/callback' },
  { file: 'routes/email.unsubscribe.tsx', path: '/email/unsubscribe' },
  { file: 'routes/api.email.ts', path: '/api/email' },
  { file: 'routes/team.tsx', path: '/team' },
  { file: 'routes/settings.tsx', path: '/settings/:section?' },
  { file: 'routes/api.account.ts', path: '/api/account' },
  { file: 'routes/api.account.photo.ts', path: '/api/account/photo' },
  { file: 'routes/api.account.identities.ts', path: '/api/account/identities' },
  { file: 'routes/api.account.security.ts', path: '/api/account/security' },
  { file: 'routes/design.tsx', path: '/design' },
  { file: 'routes/api.store.ts', path: '/api/store' },
  { file: 'routes/api.sandbox.ts', path: '/api/sandbox/:project/*' },
  { file: 'routes/api.presence.ts', path: '/api/presence' },
  { file: 'routes/api.palette.ts', path: '/api/palette' },
  { file: 'routes/api.activity.ts', path: '/api/activity' },
  { file: 'routes/api.checkpoints.ts', path: '/api/checkpoints' },
  { file: 'routes/api.secrets.ts', path: '/api/secrets' },
  { file: 'routes/api.app-data.ts', path: '/api/app-data' },
  { file: 'routes/api.team-config.ts', path: '/api/team-config' },
  { file: 'routes/api.model-choices.ts', path: '/api/model-choices' },
  { file: 'routes/api.suggestions.ts', path: '/api/suggestions' },
  { file: 'routes/api.brief.ts', path: '/api/brief' },
  { file: 'routes/api.qa-plan.ts', path: '/api/qa-plan' },
  { file: 'routes/api.telemetry.ts', path: '/api/telemetry' },
  { file: 'routes/api.apps.ts', path: '/api/apps' },
  { file: 'routes/api.infra.ts', path: '/api/infra' },
  { file: 'routes/api.hosting.ts', path: '/api/hosting' },
  { file: 'routes/api.usage.ts', path: '/api/usage' },
  { file: 'routes/api.help.ts', path: '/api/help' },
  { file: 'routes/api.hub.ts', path: '/api/hub' },
  { file: 'routes/api.hub.generate.ts', path: '/api/hub/generate' },
  { file: 'routes/api.hub.studio.ts', path: '/api/hub/studio' },
  { file: 'routes/api.hub.skill-pack.ts', path: '/api/hub/skill-pack' },
  { file: 'routes/hub.tsx', path: '/hub' },
  { file: 'routes/hub.studio.tsx', path: '/hub/studio' },
  { id: 'library-redirect', file: 'routes/library.redirect.ts', path: '/library' },
  { id: 'library-studio-redirect', file: 'routes/library.redirect.ts', path: '/library/studio' },
  { file: 'routes/projects.tsx', path: '/projects' },
  { file: 'routes/apps.tsx', path: '/apps' },
  { file: 'routes/apps.$slug.tsx', path: '/apps/:slug' },
  { file: 'routes/remix.$slug.tsx', path: '/remix/:slug' },
  { file: 'routes/share.$token.tsx', path: '/share/:token' },
  { file: 'routes/api.share.ts', path: '/api/share' },
  { file: 'routes/api.og.ts', path: '/api/og/:kind/:key' },
  { file: 'routes/starter.tsx', path: '/starter' },
  { file: 'routes/well-known.chrome-devtools.ts', path: '/.well-known/appspecific/com.chrome.devtools.json' },
  { file: 'routes/webcontainer.connect.$id.tsx', path: '/webcontainer/connect/:id' },
  { file: 'routes/webcontainer.preview.$id.tsx', path: '/webcontainer/preview/:id' },
  { file: 'routes/api.chat.ts', path: '/api/chat' },
  { file: 'routes/api.check-env-key.ts', path: '/api/check-env-key' },
  { file: 'routes/api.configured-providers.ts', path: '/api/configured-providers' },
  { file: 'routes/api.enhancer.ts', path: '/api/enhancer' },
  { file: 'routes/api.export-api-keys.ts', path: '/api/export-api-keys' },
  { file: 'routes/api.git-proxy.$.ts', path: '/api/git-proxy/*' },
  { file: 'routes/api.github-template.ts', path: '/api/github-template' },
  { file: 'routes/api.health.ts', path: '/api/health' },
  { file: 'routes/api.mcp-check.ts', path: '/api/mcp-check' },
  { file: 'routes/api.mcp-update-config.ts', path: '/api/mcp-update-config' },
  { file: 'routes/api.models.ts', path: '/api/models' },
  { file: 'routes/api.models.$provider.ts', path: '/api/models/:provider' },
  { file: 'routes/api.update.ts', path: '/api/update' },
  { file: 'routes/api.web-search.ts', path: '/api/web-search' },
  ...cloudRoutes,
] satisfies RouteConfig;
