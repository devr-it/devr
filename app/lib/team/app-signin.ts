import { appAddressConfig, appFromUrl, type AppAddressConfig } from './app-address';

/*
 * Sign in with Devr: a published app lets team members sign in with their
 * Devr account. Two ways back to the app:
 *  - redirect: the app is open on the app host (published, or the hosted Dev
 *    link). Devr sends a one-time code back to that exact app's address,
 *    and the app only accepts it if it started the sign-in (state).
 *  - preview: the app runs inside Studio's preview on another site, so the
 *    code cannot be handed over. The app opens Devr in a popup with the
 *    hash of a secret only it knows and collects the session with the secret.
 *    Dev only.
 */

export type SigninRequest =
  | { slug: string; env: 'dev' | 'prod'; mode: 'redirect'; state: string; returnUrl: string }
  | { slug: string; env: 'dev'; mode: 'preview'; challenge: string };

export const SIGNIN_CODE_MINUTES = 3;

export function parseSigninRequest(params: URLSearchParams): SigninRequest | { error: string } {
  const slug = params.get('app') ?? '';
  const env = params.get('env');

  if (!/^[a-z0-9-]{1,60}$/.test(slug) || (env !== 'dev' && env !== 'prod')) {
    return { error: 'This sign-in link is incomplete. Go back to the app and try again.' };
  }

  const challenge = params.get('challenge');

  if (challenge !== null) {
    if (env !== 'dev' || !/^[0-9a-f]{64}$/.test(challenge)) {
      return { error: 'This sign-in link is not valid. Go back to the app and try again.' };
    }

    return { slug, env, mode: 'preview', challenge };
  }

  const state = params.get('state') ?? '';
  const returnUrl = params.get('return') ?? '';

  if (!/^[0-9a-f]{32,64}$/.test(state) || !returnUrl) {
    return { error: 'This sign-in link is not valid. Go back to the app and try again.' };
  }

  return { slug, env, mode: 'redirect', state, returnUrl };
}

/**
 * The code may only go back to the app's own address on the app host: its own
 * origin (APP_HOST_DOMAIN) or its path on the shared origin. `appHost` is the
 * address config (app-address.ts) or, for the shared origin, APP_HOST_URL.
 */
export function returnAllowed(
  returnUrl: string,
  appHost: AppAddressConfig | string,
  slug: string,
  env: 'dev' | 'prod',
): boolean {
  const config = typeof appHost === 'string' ? appAddressConfig({ APP_HOST_URL: appHost }) : appHost;

  let target: URL;

  try {
    target = new URL(returnUrl);
  } catch {
    return false;
  }

  const app = appFromUrl(config, returnUrl);
  const local = target.hostname === 'localhost' || target.hostname.endsWith('.localhost');

  return (
    app !== null &&
    app.slug === slug &&
    app.env === env &&
    (target.protocol === 'https:' || local) &&
    !target.username &&
    !target.password
  );
}

export interface DevrSettings {
  enabled: boolean;

  /** Prod: "team" lets every Devr member in; "project" only people with access to the project. Dev is always "project". */
  access: 'team' | 'project';
  only: boolean;
}

export function devrSettings(config: { devr?: { enabled?: boolean; access?: string; only?: boolean } } | null) {
  const section = config?.devr;

  return {
    enabled: Boolean(section) && section?.enabled !== false,
    access: section?.access === 'project' ? 'project' : 'team',
    only: Boolean(section?.only),
  } satisfies DevrSettings;
}
