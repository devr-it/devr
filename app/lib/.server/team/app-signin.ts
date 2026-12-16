import { loadApp, loadConfig } from './app-admin';
import { AppError } from './apps';
import type { TeamUser } from './auth';
import { randomToken, sha256Hex } from './password';
import type { Sql } from './sql';
import { getProjectAccess } from './store';
import type { AppAddressConfig } from '~/lib/team/app-address';
import { returnAllowed, devrSettings, SIGNIN_CODE_MINUTES, type SigninRequest } from '~/lib/team/app-signin';

/*
 * Studio's side of Sign in with Devr: check the request, then (after the
 * person presses Continue) record a one-time grant the app host redeems.
 * See app/lib/team/app-signin.ts for the two flows.
 */

export interface SigninPrompt {
  appName: string;
  env: 'dev' | 'prod';
  mode: SigninRequest['mode'];
  returnHost: string | null;
}

async function check(sql: Sql, user: TeamUser, request: SigninRequest, appHost: AppAddressConfig | string) {
  const app = await loadApp(sql, request.slug).catch(() => null);

  if (!app) {
    throw new AppError('This app was not found.', 404);
  }

  const settings = devrSettings(await loadConfig(sql, app.id, request.env));

  if (!settings.enabled) {
    throw new AppError(
      `${app.description || app.name} does not use Sign in with Devr${request.env === 'dev' ? ' in Dev' : ''}.`,
      403,
    );
  }

  if (request.mode === 'redirect' && !returnAllowed(request.returnUrl, appHost, request.slug, request.env)) {
    throw new AppError('This sign-in link points somewhere other than the app. Go back to the app and try again.', 400);
  }

  // Dev is for the people building the app; Prod is open to the team unless the app says otherwise.
  if (
    (request.env === 'dev' || settings.access === 'project') &&
    (await getProjectAccess(sql, user, app.project_id)) === 'none'
  ) {
    throw new AppError(
      request.env === 'dev'
        ? 'Only people with access to this project can sign in to its Dev version.'
        : 'This app is limited to people with access to its project. Ask the owner to share it with you.',
      403,
    );
  }

  return app;
}

export async function prepareSignin(
  sql: Sql,
  user: TeamUser,
  request: SigninRequest,
  appHost: AppAddressConfig | string,
): Promise<SigninPrompt> {
  const app = await check(sql, user, request, appHost);

  return {
    appName: app.description || app.name,
    env: request.env,
    mode: request.mode,
    returnHost: request.mode === 'redirect' ? new URL(request.returnUrl).host : null,
  };
}

/** Records the grant; redirect mode returns where to send the browser. */
export async function approveSignin(
  sql: Sql,
  user: TeamUser,
  request: SigninRequest,
  appHost: AppAddressConfig | string,
): Promise<{ redirect: string | null }> {
  const app = await check(sql, user, request, appHost);
  const expires = `${SIGNIN_CODE_MINUTES} minutes`;

  await sql`delete from team_app_signins where expires_at < now() - interval '1 day'`;

  if (request.mode === 'preview') {
    const [row] = await sql`
      insert into team_app_signins (challenge, user_id, app_id, env, expires_at)
      values (${request.challenge}, ${user.id}, ${app.id}, ${request.env}, now() + ${expires}::interval)
      on conflict (challenge) do nothing
      returning id`;

    if (!row) {
      throw new AppError('This sign-in was already used. Go back to the app and try again.', 409);
    }

    return { redirect: null };
  }

  const code = randomToken();

  await sql`
    insert into team_app_signins (code_hash, user_id, app_id, env, expires_at)
    values (${await sha256Hex(code)}, ${user.id}, ${app.id}, ${request.env}, now() + ${expires}::interval)`;

  const target = new URL(request.returnUrl);
  target.hash = `devr_code=${code}&state=${request.state}`;

  return { redirect: target.toString() };
}
