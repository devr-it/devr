import { data, Form, redirect, useActionData, useNavigation } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { AuthCard, Field, FormError, FormNotice, primaryButtonClass } from '~/components/team/TeamShell';
import { emailBaseUrl, mailContext } from '~/lib/.server/email';
import { RESET_REQUEST_SENT, requestPasswordReset } from '~/lib/.server/team/forgot-password';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';

/*
 * "Forgot password?": ask for a reset link by email. The answer is the same
 * whether or not the address has an account (see forgot-password.ts).
 */

export const meta: MetaFunction = () => [
  { title: 'Reset your password · Devr' },
  { name: 'robots', content: 'noindex' },
];

export async function loader({ context }: LoaderFunctionArgs) {
  if (!isTeamModeConfigured(getTeamEnv(context))) {
    return redirect('/');
  }

  return null;
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const form = await request.formData();
  const email = String(form.get('email') ?? '').slice(0, 320);
  const mail = mailContext(context);

  const result = await requestPasswordReset(
    mail,
    email,
    requestMeta(request),
    emailBaseUrl(env as Record<string, unknown>, request),
  );

  if (!result.ok) {
    return data({ error: result.error, sent: false, notice: null, email }, { status: result.status });
  }

  return { error: null, sent: true, notice: RESET_REQUEST_SENT, email };
}

export default function ForgotRoute() {
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';

  if (actionData?.sent) {
    return (
      <AuthCard title="Check your email" subtitle="If the address has an account, a link is on its way.">
        <FormNotice message={actionData.notice} />
        <p className="text-[13px] text-devr-elements-textSecondary">
          Nothing after a few minutes? Check your spam folder, or ask your team’s admin for a reset link.
        </p>
        <a href="/login" className="mt-4 inline-block text-sm text-accent-500 hover:underline">
          Back to sign in
        </a>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Reset your password" subtitle="Enter your email and we’ll send you a link to choose a new one.">
      <Form method="post" replace reloadDocument>
        <FormError message={actionData?.error} />
        <Field label="Email" name="email" type="email" autoComplete="email" defaultValue={actionData?.email} />
        <button type="submit" className={primaryButtonClass + ' w-full'} disabled={busy}>
          {busy ? 'Sending…' : 'Send reset link'}
        </button>
      </Form>
      <p className="mt-4 text-center text-[13px]">
        <a href="/login" className="text-devr-elements-textSecondary hover:text-accent-500 hover:underline">
          Back to sign in
        </a>
      </p>
    </AuthCard>
  );
}
