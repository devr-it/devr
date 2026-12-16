import { Form, redirect, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { AuthCard, Field, FormError, primaryButtonClass } from '~/components/team/TeamShell';
import { emailBaseUrl, mailContext } from '~/lib/.server/email';
import { sendPasswordChanged } from '~/lib/.server/email/account-mail';
import { getPasswordReset, redeemPasswordReset, sessionCookie } from '~/lib/.server/team/auth';
import { MIN_PASSWORD_LENGTH } from '~/lib/.server/team/password';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { inOrg } from '~/lib/.server/team/tenant';

export const meta: MetaFunction = () => [{ title: 'Set a new password · Devr' }];

export async function loader({ params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const reset = params.token ? await getPasswordReset(env, params.token) : null;

  return { email: reset?.email ?? null, minPasswordLength: MIN_PASSWORD_LENGTH };
}

export async function action({ request, params, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const form = await request.formData();
  const result = await redeemPasswordReset(env, params.token ?? '', form.get('password'), requestMeta(request));

  if (!result.ok) {
    return { error: result.error };
  }

  /*
   * "Your password was changed", to the account's address (never blocks the sign-in).
   * Nobody was signed in for this request: the email is queued in the person's organization.
   */
  await inOrg(result.user.orgId, () =>
    sendPasswordChanged(mailContext(context), result.user, emailBaseUrl(env as Record<string, unknown>, request)),
  );

  return redirect('/', { headers: { 'Set-Cookie': sessionCookie(request, result.sessionToken) } });
}

export default function ResetRoute() {
  const { email, minPasswordLength } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';

  if (!email) {
    return (
      <AuthCard title="Reset link not valid" subtitle="It may have expired or already been used.">
        <p className="text-sm text-devr-elements-textSecondary">
          Request a new link, or ask your team admin for one. Links you request yourself work for 30 minutes.
        </p>
        <div className="mt-4 flex gap-4">
          <a href="/forgot" className="inline-block text-sm text-accent-500 hover:underline">
            Request a new link
          </a>
          <a href="/login" className="inline-block text-sm text-accent-500 hover:underline">
            Go to sign in
          </a>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Set a new password"
      subtitle={
        <>
          For <strong>{email}</strong>. You'll be signed out everywhere else.
        </>
      }
    >
      <Form method="post" replace reloadDocument>
        <FormError message={actionData?.error} />
        <Field
          label={`New password (at least ${minPasswordLength} characters)`}
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={minPasswordLength}
        />
        <button type="submit" className={primaryButtonClass + ' w-full'} disabled={busy}>
          {busy ? 'Saving…' : 'Save and sign in'}
        </button>
      </Form>
    </AuthCard>
  );
}
