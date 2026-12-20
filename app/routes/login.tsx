import { data, Form, redirect, useActionData, useLoaderData, useNavigation, useSearchParams } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { ProviderButtons } from '~/components/team/ProviderButtons';
import { AuthCard, Field, FormError, primaryButtonClass, safeNext } from '~/components/team/TeamShell';
import { alreadySignedInHeaders, getUserFromRequest, login, signedInHeaders } from '~/lib/.server/team/auth';
import { configuredProviders } from '~/lib/.server/team/oauth';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { editionName } from '~/lib/edition';

export const meta: MetaFunction = () => [{ title: 'Sign in · Devr' }];

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const user = await getUserFromRequest(env, request).catch(() => null);

  if (user) {
    return redirect(safeNext(new URL(request.url).searchParams.get('next')), {
      headers: alreadySignedInHeaders(request),
    });
  }

  // Devr Cloud: anyone may sign up, so the page offers it.
  return { providers: configuredProviders(env), openSignup: editionName(env) === 'cloud' };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const form = await request.formData();
  const result = await login(env, form.get('email'), form.get('password'), requestMeta(request));

  if (!result.ok) {
    // Slow down password guessing a little.
    await new Promise((resolve) => setTimeout(resolve, 400));

    return data(
      { error: result.error, email: String(form.get('email') ?? '').slice(0, 320) },
      { status: result.throttled ? 429 : 400 },
    );
  }

  return redirect(safeNext(form.get('next')), { headers: signedInHeaders(request, result.token) });
}

export default function LoginRoute() {
  const { providers, openSignup } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const [searchParams] = useSearchParams();
  const busy = navigation.state !== 'idle';

  return (
    <AuthCard title="Sign in to Devr" subtitle={openSignup ? 'Welcome back.' : 'Use the email your admin invited.'}>
      <ProviderButtons providers={providers} next={safeNext(searchParams.get('next'))} />
      <Form method="post" replace reloadDocument>
        <input type="hidden" name="next" value={searchParams.get('next') ?? '/'} />
        <FormError message={actionData?.error} />
        <Field label="Email" name="email" type="email" autoComplete="email" defaultValue={actionData?.email} />
        <Field label="Password" name="password" type="password" autoComplete="current-password" />
        <div className="-mt-1 mb-4 text-right">
          <a
            href="/forgot"
            className="text-[13px] text-devr-elements-textSecondary hover:text-accent-500 hover:underline"
          >
            Forgot password?
          </a>
        </div>
        <button type="submit" className={primaryButtonClass + ' w-full'} disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </Form>
      {openSignup ? (
        <p className="mt-4 text-center text-[13px] text-devr-elements-textSecondary">
          No account?{' '}
          <a
            href={`/signup${searchParams.get('next') ? `?next=${encodeURIComponent(searchParams.get('next') ?? '/')}` : ''}`}
            className="font-medium text-accent-500 hover:underline"
          >
            Sign up
          </a>
        </p>
      ) : (
        <p className="mt-4 text-center text-[12px] text-devr-elements-textTertiary">
          No account yet? Ask your team admin for an invite link.
        </p>
      )}
    </AuthCard>
  );
}
