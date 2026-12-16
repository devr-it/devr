import { useState } from 'react';
import { toast as notify } from 'react-toastify';
import { Row, secondaryButton, StatusPill } from './ui';
import { ProviderMark } from '~/components/team/ProviderButtons';
import { confirmAction } from '~/components/ui/ConfirmHost';
import {
  canDisconnect,
  OAUTH_PROVIDER_LABELS,
  OAUTH_PROVIDERS,
  type LinkedIdentity,
  type OAuthProvider,
  type SignInMethods as Methods,
} from '~/lib/team/oauth';

/*
 * Settings → Account → Sign-in: the password and any linked Google or GitHub
 * accounts. A linked account can be disconnected while another way to sign
 * in remains (a password, or another linked account).
 */

async function errorFrom(response: Response, fallback: string) {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return body?.error || fallback;
}

function ProviderRow({
  provider,
  linked,
  offered,
  removable,
  email,
  busy,
  onDisconnect,
}: {
  provider: OAuthProvider;
  linked: LinkedIdentity[];
  offered: boolean;
  removable: boolean;
  email: string;
  busy: boolean;
  onDisconnect: (identity: LinkedIdentity) => void;
}) {
  const label = OAUTH_PROVIDER_LABELS[provider];

  const title = (
    <span className="inline-flex items-center gap-2">
      <ProviderMark provider={provider} className="h-4 w-4 shrink-0" />
      {label}
    </span>
  );

  if (linked.length === 0) {
    return (
      <Row label={title} description={`Not connected. Uses the ${label} account for ${email}.`}>
        <a href={`/auth/${provider}?next=${encodeURIComponent('/settings/account')}`} className={secondaryButton}>
          Connect
        </a>
      </Row>
    );
  }

  return (
    <>
      {linked.map((identity) => (
        <Row
          key={identity.subject}
          label={title}
          description={
            <>
              Connected as {identity.email}.
              {removable ? null : ' It’s your only way to sign in, so set a password before disconnecting it.'}
              {offered ? null : ` Sign-in with ${label} is turned off on this server.`}
            </>
          }
        >
          <StatusPill tone="good">Connected</StatusPill>
          {removable ? (
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => onDisconnect(identity)}>
              Disconnect
            </button>
          ) : null}
        </Row>
      ))}
    </>
  );
}

export function SignInMethods({ initial, email }: { initial: Methods; email: string }) {
  const [methods, setMethods] = useState(initial);
  const [busy, setBusy] = useState(false);
  const removable = canDisconnect(methods);

  const disconnect = async (identity: LinkedIdentity) => {
    const label = OAUTH_PROVIDER_LABELS[identity.provider];

    const confirmed = await confirmAction({
      title: `Disconnect ${label}?`,
      description: `You won’t be able to sign in with the ${label} account ${identity.email} any more. You can connect it again later.`,
      confirmLabel: 'Disconnect',
      destructive: true,
    });

    if (!confirmed) {
      return;
    }

    setBusy(true);

    try {
      const response = await fetch('/api/account/identities', {
        method: 'DELETE',
        body: JSON.stringify({ provider: identity.provider, subject: identity.subject }),
        headers: { 'content-type': 'application/json' },
      });

      if (!response.ok) {
        notify.error(await errorFrom(response, `${label} could not be disconnected. Try again.`));
        return;
      }

      setMethods(((await response.json()) as { methods: Methods }).methods);
      notify.success(`${label} disconnected`);
    } catch {
      notify.error(`${label} could not be disconnected. Check your connection and try again.`);
    } finally {
      setBusy(false);
    }
  };

  const shown = OAUTH_PROVIDERS.filter(
    (provider) => methods.available.includes(provider) || methods.identities.some((row) => row.provider === provider),
  );

  // Without Google or GitHub on this server (and nothing linked), the password row below says it all.
  if (shown.length === 0) {
    return null;
  }

  return (
    <>
      <Row
        label="Password"
        description={
          methods.hasPassword
            ? 'You can sign in with your email and password.'
            : 'Not set. To add one, use “Forgot password?” on the sign-in page.'
        }
      >
        <StatusPill tone={methods.hasPassword ? 'good' : 'neutral'}>
          {methods.hasPassword ? 'Set' : 'Not set'}
        </StatusPill>
      </Row>
      {shown.map((provider) => (
        <ProviderRow
          key={provider}
          provider={provider}
          linked={methods.identities.filter((row) => row.provider === provider)}
          offered={methods.available.includes(provider)}
          removable={removable}
          email={email}
          busy={busy}
          onDisconnect={(identity) => void disconnect(identity)}
        />
      ))}
    </>
  );
}
