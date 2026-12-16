/*
 * Addresses of published apps, for the Studio (server and browser) and the
 * worker. The rules live in apphost/app-address.mjs, the one source of truth
 * the app host itself serves by; this file only re-exports them, plus the
 * summary Settings shows.
 *
 *   APP_HOST_DOMAIN set:  https://<slug>.<domain>/ and https://<slug>--dev.<domain>/
 *                         (each app its own origin)
 *   otherwise:            <APP_HOST_URL>/<slug>/ and <APP_HOST_URL>/_dev/<slug>/
 *                         (shared origin: only for trusted apps)
 */

import { addressMode, appAddressConfig, appUrl } from '../../../apphost/app-address.mjs';

export {
  addressMode,
  appAddressConfig,
  appApiUrl,
  appEndpoint,
  appFromUrl,
  appOrigin,
  appUrl as appAddress,
  connectionsServerUrl,
  DEV_PREFIX,
  DEV_SUFFIX,
  isAppSlug,
  mountPath,
  parseAppPath,
} from '../../../apphost/app-address.mjs';
export type { AddressMode, AppAddressConfig, AppEnvName } from '../../../apphost/app-address.mjs';

export interface AppAddressSummary {
  /** 'own': every app on its own origin. 'shared': one origin by path (only for trusted apps). 'none': no app host set. */
  mode: 'own' | 'shared' | 'none';

  /** What an app's address looks like, e.g. https://<app>.apps.example.com/ */
  example: string | null;
}

/** For Settings: which mode the app host is in, with an example address. */
export function appAddressSummary(env: { APP_HOST_URL?: unknown; APP_HOST_DOMAIN?: unknown }): AppAddressSummary {
  const config = appAddressConfig(env);

  if (!config.base && !config.domain) {
    return { mode: 'none', example: null };
  }

  return {
    mode: addressMode(config),
    example: appUrl(config, 'app', 'prod')?.replace('//app.', '//<app>.').replace('/app/', '/<app>/') ?? null,
  };
}
