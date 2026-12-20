import { Form, redirect, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { ProviderButtons } from '~/components/team/ProviderButtons';
import {
  AuthCard,
  Field,
  FormError,
  FormNotice,
  primaryButtonClass,
  secondaryButtonClass,
} from '~/components/team/TeamShell';
import { emailBaseUrl, mailContext } from '~/lib/.server/email';
import { sendWelcome } from '~/lib/.server/email/account-mail';
import { acceptInvite, getInvite, getUserFromRequest, reportOtherTeam, signedInHeaders } from '~/lib/.server/team/auth';
import { configuredProviders } from '~/lib/.server/team/oauth';
import { MIN_PASSWORD_LENGTH } from '~/lib/.server/team/password';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { inOrg } from '~/lib/.server/team/tenant';

export const meta: MetaFunction = () => [{ title: 'Join the team · Devr' }];

/*
 * Who is looking at the invitation, when signed in. An account belongs to one team, so
 * someone whose email already has one sees that here, and only they do: signed out, the
 * page is the same for every address, so a link never tells whether one has an account.
 */
type Viewer = {
  email: string;
  teamName: string | null;
  match: 'this-team' | 'other-team' | 'other-person';

  /** May let the inviting team know (their own, confirmed address). */
  canTell: boolean;
};

export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const invite = params.token ? await getInvite(env, params.token) : null;
  const user = await getUserFromRequest(env, request).catch(() => null);

  const viewer: Viewer | null = user
    ? {
        email: user.email,
        teamName: user.orgName ?? null,
        match:
          invite?.email !== user.email ? 'other-person' : user.orgId === invite.org_id ? 'this-team' : 'other-team',
        canTell: !user.emailUnverified,
      }
    : null;

  return {
    invite: invite ? { email: invite.email, role: invite.role, teamName: invite.org_name } : null,
    viewer,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    providers: invite ? configuredProviders(env) : [],
    token: invite ? (params.token ?? null) : null,
  };
}

export async function action({ request, params, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const form = await request.formData();

  // Signed in with the invited address, in another team: let the team that invited them know.
  if (form.get('intent') === 'tell-team') {
    const user = await getUserFromRequest(env, request);
    const told = user ? await reportOtherTeam(env, params.token ?? '', user) : false;

    return told ? { told } : { error: 'We couldn’t pass that on. Reload the page and try again.' };
  }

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

  return redirect('/', { headers: signedInHeaders(request, result.sessionToken) });
}

export default function InviteRoute() {
  const { invite, viewer, minPasswordLength, providers, token } = useLoaderData<typeof loader>();
  const actionData = useActionData() as { error?: string; name?: string; told?: boolean } | undefined;
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';

  if (!invite) {
    return (
      <AuthCard title="Invite link not valid" subtitle="It may have expired or already been used.">
        <p className="text-sm text-devr-elements-textSecondary">Ask your team admin to send you a new invite link.</p>
        <a href="/login" className="mt-4 inline-block text-sm text-accent-500 hover:underline">
          {viewer ? `Go to Devr as ${viewer.email}` : 'Go to sign in'}
        </a>
      </AuthCard>
    );
  }

  const team = invite.teamName ?? 'the team';

  if (viewer?.match === 'this-team') {
    return (
      <AuthCard title={`You’re already in ${team}`} subtitle={`Signed in as ${viewer.email}.`}>
        <a href="/" className={primaryButtonClass + ' w-full'}>
          Open Devr
        </a>
      </AuthCard>
    );
  }

  if (viewer?.match === 'other-team') {
    return (
      <AuthCard
        title="You’re in another team"
        subtitle={
          <>
            You’re signed in as <strong>{viewer.email}</strong>.
          </>
        }
      >
        <FormError message={actionData?.error} />
        <div className="space-y-3 text-[14px] leading-relaxed text-devr-elements-textSecondary">
          <p>
            This email already has a Devr account, in <strong>{viewer.teamName ?? 'another team'}</strong>. An account
            can be in one team. Nothing has changed: your account, team and projects are as they were.
          </p>
          <p>
            So this email can’t join <strong>{team}</strong>. To join, ask them to invite a different email address of
            yours. That makes a second, separate account.
          </p>
        </div>
        {actionData?.told ? (
          <div className="mt-4">
            <FormNotice message={`Done. ${team} can now see that they need to invite a different address.`} />
          </div>
        ) : viewer.canTell ? (
          <Form method="post" replace className="mt-5">
            <input type="hidden" name="intent" value="tell-team" />
            <button type="submit" className={primaryButtonClass + ' w-full'} disabled={busy}>
              {busy ? 'Letting them know…' : 'Let them know'}
            </button>
            <p className="mt-2 text-center text-[12px] text-devr-elements-textTertiary">
              They’ll see that this email is already in another team, not which one.
            </p>
          </Form>
        ) : null}
        <a href="/" className={secondaryButtonClass + ' mt-4 w-full'}>
          Stay in {viewer.teamName ?? 'my team'}
        </a>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={invite.teamName ? `Join ${invite.teamName}` : 'Join your team'}
      subtitle={
        <>
          Set up your account for <strong>{invite.email}</strong>.
        </>
      }
    >
      {viewer ? (
        <p
          role="status"
          className="mb-5 rounded-[12px] bg-amber-500/10 px-3.5 py-2.5 text-[13px] text-devr-elements-textPrimary"
        >
          You’re signed in as <strong>{viewer.email}</strong>
          {viewer.teamName ? ` (${viewer.teamName})` : ''}. This invite is for another email. Joining makes a separate
          account and switches you to it.{' '}
          <a href="/" className="font-medium text-accent-500 underline">
            Keep using this account
          </a>
        </p>
      ) : null}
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
      {viewer ? null : (
        <p className="mt-4 text-center text-[13px] text-devr-elements-textSecondary">
          Already use Devr with this email?{' '}
          <a
            href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}
            className="font-medium text-accent-500 hover:underline"
          >
            Sign in
          </a>
        </p>
      )}
    </AuthCard>
  );
}
