import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { toast as notify } from 'react-toastify';
import { FieldError, Group, inputClass, primaryButton, Row, secondaryButton, StatusPill } from './ui';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { LocalDateTime, TimeAgo } from '~/components/ui/TimeAgo';
import { classNames } from '~/utils/classNames';

/*
 * Settings → Account: change your password, and see and sign out the places
 * you're signed in. Both talk to /api/account/security.
 */

export interface AccountSession {
  id: string;
  created_at: string;
  last_seen_at: string;
  ip: string | null;
  device: string;
  current: boolean;
}

interface SecurityData {
  sessions: AccountSession[];
  minPasswordLength: number;
}

async function post(body: Record<string, unknown>): Promise<{ ok: boolean; notice?: string; error?: string }> {
  try {
    const response = await fetch('/api/account/security', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    });

    const result = (await response.json().catch(() => ({}))) as { notice?: string; error?: string };

    return { ok: response.ok, ...result };
  } catch {
    return { ok: false, error: 'Check your connection and try again.' };
  }
}

/** The device icon for a session, from the browser and system the server recognised. */
function deviceIcon(device: string) {
  return /iphone|android|ipad|mobile/i.test(device) ? 'i-ph:device-mobile' : 'i-ph:desktop';
}

function PasswordRow({ hasPassword, minLength }: { hasPassword: boolean; minLength: number }) {
  const id = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);

  if (!hasPassword) {
    return (
      <Row
        label="Change password"
        description="You sign in with Google or GitHub and have no password yet. To add one, use “Forgot password?” on the sign-in page."
      />
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();

    if (next.length < minLength) {
      setProblem(`Use at least ${minLength} characters.`);
      return;
    }

    setSaving(true);

    const result = await post({ intent: 'change-password', currentPassword: current, newPassword: next });
    setSaving(false);

    if (!result.ok) {
      setProblem(result.error ?? 'Your password could not be changed. Try again.');
      return;
    }

    setCurrent('');
    setNext('');
    notify.success(result.notice ?? 'Password changed');
    window.dispatchEvent(new Event('devr:sessions-changed'));
  };

  return (
    <div className="border-b border-devr-elements-borderColor px-5 py-4 last:border-b-0">
      <div className="text-[14px] font-medium text-devr-elements-textPrimary">Change password</div>
      <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">Changing it signs you out everywhere else.</p>
      <form onSubmit={submit} noValidate className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <label className="block">
          <span className="mb-1.5 block text-[13px] font-medium text-devr-elements-textSecondary">
            Current password
          </span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={({ target }) => {
              setCurrent(target.value);
              setProblem(undefined);
            }}
            className={inputClass}
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[13px] font-medium text-devr-elements-textSecondary">
            New password ({minLength}+ characters)
          </span>
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={minLength}
            value={next}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-error` : undefined}
            onChange={({ target }) => {
              setNext(target.value);
              setProblem(undefined);
            }}
            className={inputClass}
          />
        </label>
        <button type="submit" className={classNames(primaryButton, 'h-10')} disabled={saving || !current || !next}>
          {saving ? 'Saving…' : 'Change password'}
        </button>
        <div className="sm:col-span-3 empty:hidden">
          <FieldError id={`${id}-error`} message={problem} />
        </div>
      </form>
    </div>
  );
}

function SessionsGroup({ sessions, onChanged }: { sessions: AccountSession[] | null; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const others = sessions?.filter((session) => !session.current).length ?? 0;

  const run = async (body: Record<string, unknown>) => {
    setBusy(true);

    const result = await post(body);
    setBusy(false);

    if (result.ok) {
      notify.success(result.notice ?? 'Done');
    } else {
      notify.error(result.error ?? 'That did not work. Try again.');
    }

    onChanged();
  };

  const signOutOthers = async () => {
    const confirmed = await confirmAction({
      title: 'Sign out everywhere else?',
      description: `You stay signed in here. ${others === 1 ? 'The other device' : `The other ${others} devices`} will need to sign in again.`,
      confirmLabel: 'Sign out others',
    });

    if (confirmed) {
      await run({ intent: 'revoke-other-sessions' });
    }
  };

  return (
    <Group
      title="Where you’re signed in"
      description="Browsers and devices with access to your account."
      action={
        others > 0 ? (
          <button type="button" className={secondaryButton} disabled={busy} onClick={() => void signOutOthers()}>
            Sign out others
          </button>
        ) : null
      }
    >
      {sessions === null ? (
        <div role="status" aria-label="Loading" className="space-y-3 px-5 py-4">
          <div className="sy-skeleton h-4 w-1/2" />
          <div className="sy-skeleton h-3 w-1/3" />
        </div>
      ) : (
        <ul>
          {sessions.map((session) => (
            <li
              key={session.id}
              className="flex items-center gap-3 border-b border-devr-elements-borderColor px-5 py-3.5 last:border-b-0"
            >
              <span
                aria-hidden="true"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-devr-elements-background-depth-2 text-devr-elements-textSecondary"
              >
                <span className={classNames(deviceIcon(session.device), 'text-[18px]')} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] font-medium text-devr-elements-textPrimary">
                  <span className="truncate">{session.device}</span>
                  {session.current ? <StatusPill tone="good">This browser</StatusPill> : null}
                </div>
                <div className="mt-0.5 text-[12.5px] text-devr-elements-textTertiary">
                  {session.ip ?? 'Unknown IP'} · active <TimeAgo value={session.last_seen_at} /> · signed in{' '}
                  <LocalDateTime value={session.created_at} />
                </div>
              </div>
              {session.current ? null : (
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={busy}
                  onClick={() => void run({ intent: 'revoke-session', sessionId: session.id })}
                  aria-label={`Sign out ${session.device}`}
                >
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Group>
  );
}

/*
 * The Sign-in group (the ways in, then changing the password, then signing out
 * here) and, below it, every place this account is signed in.
 */
export function AccountSecurity({
  hasPassword,
  signInMethods,
  signOut,
}: {
  hasPassword: boolean;
  signInMethods?: ReactNode;
  signOut: ReactNode;
}) {
  const [data, setData] = useState<SecurityData | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/account/security');

      if (!response.ok) {
        throw new Error(String(response.status));
      }

      setData((await response.json()) as SecurityData);
    } catch {
      notify.error('Your sessions could not be loaded. Reload the page to try again.');
      setData((current) => current ?? { sessions: [], minPasswordLength: 10 });
    }
  }, []);

  // Links to /settings/account#security land here; the section loads after the page, so scroll once it's in.
  useEffect(() => {
    if (window.location.hash === '#security') {
      document.getElementById('security')?.scrollIntoView({ block: 'start' });
    }
  }, []);

  useEffect(() => {
    void load();

    const reload = () => void load();
    window.addEventListener('devr:sessions-changed', reload);

    return () => window.removeEventListener('devr:sessions-changed', reload);
  }, [load]);

  return (
    <div id="security" className="scroll-mt-6">
      <Group title="Sign-in">
        {signInMethods}
        <PasswordRow hasPassword={hasPassword} minLength={data?.minPasswordLength ?? 10} />
        {signOut}
      </Group>
      <SessionsGroup sessions={data?.sessions ?? null} onChanged={() => void load()} />
    </div>
  );
}
