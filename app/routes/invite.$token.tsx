import { Form, redirect, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { ProviderButtons } from '~/components/team/ProviderButtons';
import { AuthCard, Field, FormError, primaryButtonClass } from '~/components/team/TeamShell';
import { emailBaseUrl, mailContext } from '~/lib/.server/email';
import { sendWelcome } from '~/lib/.server/email/account-mail';
import { acceptInvite, getInvite, sessionCookie } from '~/lib/.server/team/auth';
import { configuredProviders } from '~/lib/.server/team/oauth';
import { MIN_PASSWORD_LENGTH } from '~/lib/.server/team/password';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { inOrg } from '~/lib/.server/team/tenant';

export const meta: MetaFunction = () => [{ title: 'Join the team · Devr' }];

export async function loader({ params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const invite = params.token ? await getInvite(env, params.token) : null;

  return {
    invite: invite ? { email: invite.email, role: invite.role } : null,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    providers: invite ? configuredProviders(env) : [],
    token: invite ? (params.token ?? null) : null,
  };
}

export async function action({ request, params, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const form = await request.formData();

  const result = await acceptInvite(
    env,
    params.token ?? '',
    form.get('name'),
    form.get('password'),
    requestMeta(request),
  );

  if (!result.ok) {
    return { error: result.error, name: String(form.get('name') ?? '') };
  }

  // Nobody was signed in for this request: the email is queued in the person's organization.
  await inOrg(result.user.orgId, () =>
    sendWelcome(mailContext(context), result.user, emailBaseUrl(env as Record<string, unknown>, request)),
  );

  return redirect('/', { headers: { 'Set-Cookie': sessionCookie(request, result.sessionToken) } });
}

export default function InviteRoute() {
  const { invite, minPasswordLength, providers, token } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';

  if (!invite) {
    return (
      <AuthCard title="Invite link not valid" subtitle="It may have expired or already been used.">
        <p className="text-sm text-devr-elements-textSecondary">Ask your team admin to send you a new invite link.</p>
        <a href="/login" className="mt-4 inline-block text-sm text-accent-500 hover:underline">
          Go to sign in
        </a>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Join your team"
      subtitle={
        <>
          Set up your account for <strong>{invite.email}</strong>.
        </>
      }
    >
      <ProviderButtons providers={providers} invite={token} />
      <Form method="post" replace reloadDocument>
        <FormError message={actionData?.error} />
        <Field label="Email" name="email" type="email" defaultValue={invite.email} readOnly required={false} />
        <Field label="Your name" name="name" autoComplete="name" defaultValue={actionData?.name} />
        <Field
          label={`Password (at least ${minPasswordLength} characters)`}
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={minPasswordLength}
        />
        <button type="submit" className={primaryButtonClass + ' w-full'} disabled={busy}>
          {busy ? 'Creating account…' : 'Create account'}
        </button>
      </Form>
    </AuthCard>
  );
}
