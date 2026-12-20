import http from 'node:http';
import postgres from 'postgres';
import { appAddressConfig, addressMode } from './app-address.mjs';
import { createHost } from './host.mjs';
import { installConsoleRedaction } from './redact.mjs';
import { createTenancy, enforceRoleWhenReady, tenantRoleUsable } from './tenancy.mjs';

/*
 * Devr app host. Serves apps published from Studio, each on its own
 * address when APP_HOST_DOMAIN is set (wildcard DNS and certificate):
 *   prod: https://<slug>.<APP_HOST_DOMAIN>/   dev: https://<slug>--dev.<APP_HOST_DOMAIN>/
 * and otherwise all on one shared origin (only for trusted apps):
 *   prod: <APP_HOST_URL>/<slug>/              dev: <APP_HOST_URL>/_dev/<slug>/
 * Addresses are built and read in app-address.mjs. Runs on its own domain, separate from Studio, so a published app can never
 * read Studio's cookies or call Studio's API as the signed-in user.
 * The request handling lives in host.mjs.
 */

// Every log line goes through secret redaction (API keys, tokens, Bearer values, passwords in URLs).
installConsoleRedaction();

const PORT = Number(process.env.PORT) || 8080;

/** Devr's origin, from STUDIO_URL (set on the app host service). */
const STUDIO_ORIGIN = (() => {
  const raw = process.env.STUDIO_URL || '';

  if (!raw) {
    return '';
  }

  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`).origin;
  } catch {
    return '';
  }
})();

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

/*
 * Connections carry their organization (tenancy.mjs): one small pool per
 * organization with recent traffic, one for the system lookups (which
 * organization owns an app) and one with no organization (sees nothing).
 */
const connect = (connection) =>
  postgres(process.env.DATABASE_URL, { max: 4, idle_timeout: 30, onnotice: () => undefined, connection });

const probe = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => undefined });
const role = await tenantRoleUsable(probe);
await probe.end({ timeout: 2 }).catch(() => undefined);

if (!role) {
  console.warn('The devr_tenant role is not set up yet: connecting as the login role until the Studio has created it.');
}

const tenancy = createTenancy(connect, { role, maxOrgPools: 16 });
const stopLooking = role ? () => undefined : enforceRoleWhenReady(tenancy);
const sql = tenancy.sql;

// Connectors need Devr's secret key to read project secrets; without it they answer 503.
const masterKey = (process.env.TEAM_SECRET_KEY || '').length >= 32 ? process.env.TEAM_SECRET_KEY : '';

const previousKey =
  (process.env.TEAM_SECRET_KEY_PREVIOUS || '').length >= 32 ? process.env.TEAM_SECRET_KEY_PREVIOUS : '';

const fileQuotaBytes = (Number(process.env.APP_FILES_QUOTA_MB) || 500) * 1024 * 1024;

// APP_HOST_DOMAIN (each app its own address) and APP_HOST_URL (the bare app host), as on the Studio.
const addresses = appAddressConfig(process.env);

if (process.env.APP_HOST_DOMAIN && !addresses.domain) {
  console.error('APP_HOST_DOMAIN is not a domain name (expected something like apps.example.com)');
  process.exit(1);
}

const server = http.createServer(
  createHost(sql, { masterKey, previousKey, fileQuotaBytes, studioOrigin: STUDIO_ORIGIN, addresses, tenancy }),
);

server.listen(PORT, () =>
  console.log(
    addressMode(addresses) === 'own'
      ? `App host listening on ${PORT}: each app at <app>.${addresses.domain}`
      : `App host listening on ${PORT}: apps share one origin by path (set APP_HOST_DOMAIN to give each app its own address)`,
  ),
);

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    stopLooking();
    server.close();
    tenancy.end({ timeout: 5 }).finally(() => process.exit(0));
  });
}
