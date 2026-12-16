import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { Group, Row, secondaryButton, SkeletonRows, StatusPill, type StatusTone } from './ui';
import { Switch } from '~/components/ui/Switch';
import { TimeAgo } from '~/components/ui/TimeAgo';

/*
 * Settings → Account → Email. Everyone chooses the optional email they get
 * (account and security email always arrives). Admins also see how this
 * server sends email, can send themselves a test, and see the last 20 emails
 * (addresses masked).
 */

interface OutboxRow {
  id: string;
  kind: string;
  to: string;
  status: 'queued' | 'sent' | 'failed';
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

interface EmailState {
  preferences: { billing: boolean; product: boolean };
  billingAlerts: boolean;
  admin: {
    status: { configured: boolean; transport: string; label: string; from: string; problem: string | null };
    recent: OutboxRow[];
  } | null;
}

const KIND_LABELS: Record<string, string> = {
  team_invite: 'Team invite',
  app_invite: 'App invite',
  welcome: 'Welcome',
  password_reset: 'Password reset',
  password_changed: 'Password changed',
  member_removed: 'Access removed',
  role_changed: 'Role changed',
  test: 'Test email',
};

const kindLabel = (kind: string) =>
  KIND_LABELS[kind] ??
  kind
    .replace(/^(billing|operator)_/, '')
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());

const STATUS_TONE: Record<OutboxRow['status'], StatusTone> = { sent: 'good', queued: 'neutral', failed: 'bad' };

async function errorOf(response: Response, fallback: string) {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return body?.error || fallback;
}

export function EmailSettings() {
  const [state, setState] = useState<EmailState | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/email', { headers: { Accept: 'application/json' } });

      if (!response.ok) {
        throw new Error();
      }

      setState((await response.json()) as EmailState);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Partial<EmailState['preferences']>) => {
    setSaving(true);

    try {
      const response = await fetch('/api/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'preferences', ...patch }),
      });

      if (!response.ok) {
        throw new Error(await errorOf(response, 'Couldn’t save. Try again.'));
      }

      const { preferences } = (await response.json()) as { preferences: EmailState['preferences'] };
      setState((current) => (current ? { ...current, preferences } : current));
      toast.success('Email preferences saved');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Couldn’t save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);

    try {
      const response = await fetch('/api/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'test' }),
      });

      const body = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;

      if (!response.ok) {
        throw new Error(body?.error || 'The test email didn’t go out.');
      }

      toast.success(body?.message ?? 'Test email sent.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The test email didn’t go out.');
    } finally {
      setTesting(false);
      void load();
    }
  };

  if (failed) {
    return (
      <Group title="Email">
        <Row label="Email settings couldn’t load" description="Check your connection and try again.">
          <button type="button" className={secondaryButton} onClick={() => void load()}>
            Try again
          </button>
        </Row>
      </Group>
    );
  }

  if (!state) {
    return <SkeletonRows rows={2} />;
  }

  const { preferences, admin } = state;

  return (
    <>
      <div id="email" className="scroll-mt-6" />
      <Group title="Email" description="Email about your account, sign-in and security always arrives.">
        <Row label="Account and security" description="Invites, password resets and security notices.">
          <Switch checked disabled aria-label="Account and security email (always on)" />
        </Row>
        {state.billingAlerts ? (
          <Row
            label="Billing alerts"
            htmlFor="email-billing"
            description="Renewals, credits added, low balance and plan changes. A failed payment or running out of credits is always sent."
          >
            <Switch
              id="email-billing"
              checked={preferences.billing}
              disabled={saving}
              aria-label="Billing alerts by email"
              onCheckedChange={(value) => void save({ billing: value })}
            />
          </Row>
        ) : null}
        <Row label="Product updates" htmlFor="email-product" description="Occasional news about what’s new in Devr.">
          <Switch
            id="email-product"
            checked={preferences.product}
            disabled={saving}
            aria-label="Product updates by email"
            onCheckedChange={(value) => void save({ product: value })}
          />
        </Row>
      </Group>

      {admin ? (
        <Group
          title="Sending email"
          description="How this server sends invites, password resets and notices. Only admins see this."
          action={
            <button
              type="button"
              className={secondaryButton}
              disabled={!admin.status.configured || testing}
              onClick={() => void sendTest()}
            >
              <span aria-hidden="true" className="i-ph:paper-plane-tilt" />
              {testing ? 'Sending…' : 'Send a test email to me'}
            </button>
          }
        >
          <Row
            label={
              <span className="flex items-center gap-2">
                {admin.status.configured ? admin.status.label : 'Not configured'}
                <StatusPill tone={admin.status.problem ? 'bad' : admin.status.configured ? 'good' : 'neutral'}>
                  {admin.status.problem ? 'Needs attention' : admin.status.configured ? 'Ready' : 'Off'}
                </StatusPill>
              </span>
            }
            description={
              admin.status.problem ??
              (admin.status.configured
                ? `Sent from ${admin.status.from}.`
                : 'Set SMTP_USER and SMTP_PASSWORD on the server (a Google Workspace app password works), or RESEND_API_KEY. Until then, invites show a link to copy.')
            }
          />
          {admin.recent.length ? (
            <ul aria-label="Recent emails">
              {admin.recent.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-col gap-1 border-b border-devr-elements-borderColor px-5 py-3 last:border-b-0 sm:flex-row sm:items-center sm:gap-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] text-devr-elements-textPrimary">
                      {kindLabel(row.kind)}{' '}
                      <span className="text-[13px] text-devr-elements-textSecondary">to {row.to}</span>
                    </div>
                    {row.lastError ? (
                      <div className="truncate text-[12px] text-devr-elements-textTertiary" title={row.lastError}>
                        {row.lastError}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-[12.5px] text-devr-elements-textTertiary">
                    <StatusPill tone={STATUS_TONE[row.status]}>
                      {row.status === 'queued' && row.lastError
                        ? 'Retrying'
                        : row.status === 'queued'
                          ? 'Queued'
                          : row.status === 'sent'
                            ? 'Sent'
                            : 'Failed'}
                    </StatusPill>
                    <TimeAgo value={row.createdAt} />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-5 py-4 text-[13px] text-devr-elements-textSecondary">No emails sent yet.</p>
          )}
        </Group>
      ) : null}
    </>
  );
}
