/*
 * App keys: how an app with its own server (the Full stack starter on Railway)
 * proves which app it is when it calls the app host's connections API.
 *
 *   syk1.<app id>.<dev|prod>.<HMAC-SHA256(TEAM_SECRET_KEY, "devr-app-key:v1:<app id>:<env>")>
 *
 * Derived, not stored: the worker sets it as DEVR_APP_KEY when it sets up
 * the app's hosting, and the app host recomputes it to check (with
 * TEAM_SECRET_KEY_PREVIOUS too while the key is being rotated). The key names
 * one app and one environment, so it can never use another app's connections.
 * Its only import is apphost/app-address.mjs (plain JavaScript, the one source
 * of truth for app host addresses), so the worker can load it directly.
 * Mirrored by apphost/connections.mjs (verifyAppKey).
 */

import { appAddressConfig, connectionsServerUrl } from '../../../../apphost/app-address.mjs';

export type AppKeyEnv = 'dev' | 'prod';

const PREFIX = 'syk1';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signature(masterKey: string, appId: string, env: AppKeyEnv): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(masterKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`devr-app-key:v1:${appId}:${env}`));

  return toBase64Url(new Uint8Array(mac));
}

export async function deriveAppKey(masterKey: string, appId: string, env: AppKeyEnv): Promise<string> {
  if (!masterKey || masterKey.length < 32) {
    throw new Error('TEAM_SECRET_KEY is needed to create app keys.');
  }

  if (!/^[0-9a-f-]{36}$/i.test(appId)) {
    throw new Error('Not an app id.');
  }

  return `${PREFIX}.${appId}.${env}.${await signature(masterKey, appId, env)}`;
}

/** The app and environment a key names, when it was made with one of these secret keys. */
export async function verifyAppKey(
  key: string,
  masterKeys: string[],
): Promise<{ appId: string; env: AppKeyEnv } | null> {
  const parts = String(key ?? '').split('.');

  if (parts.length !== 4 || parts[0] !== PREFIX || (parts[2] !== 'dev' && parts[2] !== 'prod')) {
    return null;
  }

  const [, appId, env, given] = parts as [string, string, AppKeyEnv, string];

  if (!/^[0-9a-f-]{36}$/i.test(appId)) {
    return null;
  }

  for (const masterKey of masterKeys) {
    if (!masterKey || masterKey.length < 32) {
      continue;
    }

    const expected = await signature(masterKey, appId, env);

    let diff = expected.length ^ given.length;

    for (let index = 0; index < expected.length; index++) {
      diff |= expected.charCodeAt(index) ^ (given.charCodeAt(index) || 0);
    }

    if (diff === 0) {
      return { appId, env };
    }
  }

  return null;
}

/** Variables an app with its own server needs to use connections. */
export async function connectionVariables(input: {
  masterKey: string;
  appId: string;
  env: AppKeyEnv;
  appHostUrl: string;
}): Promise<Record<string, string>> {
  const url = connectionsServerUrl(appAddressConfig({ APP_HOST_URL: input.appHostUrl })) ?? '';
  const key = await deriveAppKey(input.masterKey, input.appId, input.env);

  return { DEVR_CONNECTIONS_URL: url, DEVR_APP_KEY: key };
}
