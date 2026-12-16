import { data, Form, redirect, useActionData, useLoaderData, useNavigation } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { AuthCard, FormNotice, primaryButtonClass } from '~/components/team/TeamShell';
import { CATEGORY_LABELS, unsubscribeWithToken, verifyUnsubscribeToken } from '~/lib/.server/email/preferences';
import { getTeamEnv, isTeamModeConfigured, withSystem } from '~/lib/.server/team/sql';

/*
 * One-click unsubscribe from optional email (product updates, and the Cloud code's own kinds).
 * Opening the link shows a button (so link scanners in mail clients don't
 * unsubscribe anyone); mail providers' one-click POST (RFC 8058,
 * "List-Unsubscribe=One-Click") unsubscribes directly. The token is signed
 * and names a person and a kind of mail, never an address.
 */

export const meta: MetaFunction = () => [{ title: 'Unsubscribe · Devr' }, { name: 'robots', content: 'noindex' }];

const tokenFrom = (request: Request) => new URL(request.url).searchParams.get('t') ?? '';

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const token = tokenFrom(request);

  const verified = await withSystem(env, 'email.unsubscribe', (sql) => verifyUnsubscribeToken(sql, token)).catch(
    () => null,
  );

  return { token: verified ? token : null, label: verified ? CATEGORY_LABELS[verified.category] : null };
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return data({ done: false, label: null }, { status: 404 });
  }

  const form = await request.formData().catch(() => null);
  const token = String(form?.get('t') ?? '') || tokenFrom(request);

  const result = await withSystem(env, 'email.unsubscribe', (sql) => unsubscribeWithToken(sql, token)).catch(
    () => null,
  );

  if (!result) {
    return data({ done: false, label: null }, { status: 400 });
  }

  return { done: true, label: CATEGORY_LABELS[result.category] };
}

export default function UnsubscribeRoute() {
  const { token, label } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();

  if (actionData?.done) {
    return (
      <AuthCard title="You’re unsubscribed" subtitle={`You won’t get ${actionData.label?.toLowerCase()} by email.`}>
        <FormNotice message="Saved. Emails about your account and security still arrive." />
        <a href="/settings/account#email" className="inline-block text-sm text-accent-500 hover:underline">
          Change email preferences
        </a>
      </AuthCard>
    );
  }

  if (!token || actionData) {
    return (
      <AuthCard title="Link not valid" subtitle="This unsubscribe link isn’t valid anymore.">
        <p className="text-sm text-devr-elements-textSecondary">
          Sign in and change what you get in Settings → Account → Email.
        </p>
        <a href="/settings/account#email" className="mt-4 inline-block text-sm text-accent-500 hover:underline">
          Open email preferences
        </a>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Unsubscribe" subtitle={`Stop getting ${label?.toLowerCase()} from Devr by email?`}>
      <Form method="post" replace>
        <input type="hidden" name="t" value={token} />
        <button type="submit" className={primaryButtonClass + ' w-full'} disabled={navigation.state !== 'idle'}>
          Unsubscribe from {label?.toLowerCase()}
        </button>
      </Form>
      <p className="mt-4 text-center text-[12px] text-devr-elements-textTertiary">
        Emails about your account and security always arrive.
      </p>
    </AuthCard>
  );
}
