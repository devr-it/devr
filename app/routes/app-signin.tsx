import { useEffect } from 'react';
import { data, Form, redirect, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { AuthCard, FormError, primaryButtonClass, secondaryButtonClass } from '~/components/team/TeamShell';
import { approveSignin, prepareSignin } from '~/lib/.server/team/app-signin';
import { AppError } from '~/lib/.server/team/apps';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { appAddressConfig } from '~/lib/team/app-address';
import { parseSigninRequest } from '~/lib/team/app-signin';

/*
 * Sign in with Devr: an app sends a team member here; they confirm with one
 * click and go back signed in (see app/lib/team/app-signin.ts).
 */

export const meta: MetaFunction = () => [{ title: 'Sign in with Devr' }];

const NO_FRAMES = {
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
};

function context(args: LoaderFunctionArgs | ActionFunctionArgs) {
  const env = getTeamEnv(args.context);
  const url = new URL(args.request.url);

  return {
    env,
    url,
    user: args.context.teamUser,
    appHost: appAddressConfig(env),
    parsed: parseSigninRequest(url.searchParams),
  };
}

export async function loader(args: LoaderFunctionArgs) {
  const { env, url, user, appHost, parsed } = context(args);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  if (!user) {
    return redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  }

  const account = { name: user.name || user.email, email: user.email };

  if ('error' in parsed) {
    return data({ error: parsed.error, prompt: null, account, cancelUrl: null }, { headers: NO_FRAMES });
  }

  try {
    const prompt = await withSql(env, (sql) => prepareSignin(sql, user, parsed, appHost));
    const cancelUrl = parsed.mode === 'redirect' ? parsed.returnUrl : null;

    return data({ error: null, prompt, account, cancelUrl }, { headers: NO_FRAMES });
  } catch (error) {
    if (error instanceof AppError) {
      return data({ error: error.message, prompt: null, account, cancelUrl: null }, { headers: NO_FRAMES });
    }

    throw error;
  }
}

export async function action(args: ActionFunctionArgs) {
  const { env, user, appHost, parsed } = context(args);

  if (!user) {
    return data({ error: 'Sign in to Devr first.', done: false }, { status: 401 });
  }

  if ('error' in parsed) {
    return data({ error: parsed.error, done: false }, { status: 400 });
  }

  try {
    const result = await withSql(env, (sql) => approveSignin(sql, user, parsed, appHost));

    return result.redirect ? redirect(result.redirect) : { error: null, done: true };
  } catch (error) {
    if (error instanceof AppError) {
      return data({ error: error.message, done: false }, { status: error.status });
    }

    throw error;
  }
}

export default function AppSigninRoute() {
  const { error, prompt, account, cancelUrl } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== 'idle';
  const done = Boolean(result && 'done' in result && result.done);

  useEffect(() => {
    if (done) {
      // Preview popup: the app picks up the session by itself.
      const timer = setTimeout(() => window.close(), 900);
      return () => clearTimeout(timer);
    }

    return undefined;
  }, [done]);

  if (done) {
    return (
      <AuthCard title="You're signed in" subtitle="Return to the app. You can close this window.">
        <button type="button" className={`${secondaryButtonClass} w-full`} onClick={() => window.close()}>
          Close window
        </button>
      </AuthCard>
    );
  }

  if (!prompt) {
    return (
      <AuthCard title="Can't sign you in" subtitle={error}>
        <p className="text-center text-[13px] text-devr-elements-textSecondary">
          Signed in to Devr as {account.email}.
        </p>
      </AuthCard>
    );
  }

  const initials = account.name
    .split(/\s+/)
    .map((word) => word[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <AuthCard
      title={`Sign in to ${prompt.appName}`}
      subtitle={prompt.env === 'dev' ? 'Dev version, for testing' : 'with your Devr account'}
    >
      <FormError message={result?.error} />
      <div className="flex items-center gap-3 rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-500 text-[14px] font-semibold text-onaccent">
          {initials}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-medium text-devr-elements-textPrimary">{account.name}</span>
          <span className="block truncate text-[12.5px] text-devr-elements-textSecondary">{account.email}</span>
        </span>
      </div>
      <p className="mt-4 text-[13px] leading-relaxed text-devr-elements-textSecondary">
        {prompt.appName} gets your name, email and Devr role.{' '}
        {prompt.mode === 'preview'
          ? 'Only continue if you just pressed “Sign in with Devr” in the app preview.'
          : `You'll go back to ${prompt.returnHost}.`}
      </p>
      <Form method="post" className="mt-5 flex gap-2">
        {cancelUrl ? (
          <a href={cancelUrl} className={`${secondaryButtonClass} flex-1 justify-center`}>
            Cancel
          </a>
        ) : (
          <button type="button" className={`${secondaryButtonClass} flex-1`} onClick={() => window.close()}>
            Cancel
          </button>
        )}
        <button type="submit" className={`${primaryButtonClass} flex-1`} disabled={busy}>
          {busy ? 'Signing in…' : 'Continue'}
        </button>
      </Form>
    </AuthCard>
  );
}
