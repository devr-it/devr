import { useEffect, useId, useRef } from 'react';
import { Form } from 'react-router';
import { toast } from 'react-toastify';
import { useCloudEdition } from '~/components/team/StudioRail';
import { inputClass } from '~/components/team/TeamShell';
import { TimeAgo } from '~/components/ui/TimeAgo';
import { INVITE_DAYS, type AppInvite } from '~/lib/team/app-invites';
import { classNames } from '~/utils/classNames';

/*
 * Apps → People: invite someone by email with one of the app's roles, and see
 * who hasn't joined yet (send again, cancel). People who joined show in the
 * user list below this.
 */

interface AppPeopleProps {
  invites: AppInvite[];
  roles: string[];
  canInvite: boolean;
  emailReady: boolean;
  env: 'dev' | 'prod';
  action: string;
  busy: boolean;

  /** From the last action, when the email didn't go out: the link to pass on. */
  link?: string;
  linkFor?: string;

  /** Changes after each successful invite action, to clear the form. */
  done?: unknown;
}

const smallButton =
  'inline-flex h-7 items-center rounded-full border border-devr-elements-borderColor bg-transparent px-2.5 text-[12px] text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60 disabled:opacity-50';

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`Copied ${what}.`);
  } catch {
    toast.error('Couldn’t copy. Select the link and copy it yourself.');
  }
}

export function AppPeople({
  invites,
  roles,
  canInvite,
  emailReady,
  env,
  action,
  busy,
  link,
  linkFor,
  done,
}: AppPeopleProps) {
  const formRef = useRef<HTMLFormElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const emailId = useId();
  const roleId = useId();
  const helpId = useId();
  const cloud = useCloudEdition();

  // Clear the form once an invite went out (or its link is ready), and select a new link.
  useEffect(() => {
    if (done) {
      formRef.current?.reset();
    }
  }, [done]);

  useEffect(() => {
    if (link) {
      linkRef.current?.select();
    }
  }, [link]);

  const defaultRole = roles[roles.length - 1];

  return (
    <div className="space-y-4">
      {canInvite ? (
        <section
          aria-labelledby={`${emailId}-title`}
          className="rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id={`${emailId}-title`} className="text-[15px] font-semibold text-devr-elements-textPrimary">
              Invite people
            </h2>
            <span className="text-[12px] text-devr-elements-textTertiary">
              {env === 'prod' ? 'To the live app (Prod)' : 'To the test version (Dev)'}
            </span>
          </div>
          <p id={helpId} className="mt-1 text-[13px] text-devr-elements-textSecondary">
            {emailReady
              ? `They get an email with a link that signs them in. It works once and expires in ${INVITE_DAYS} days.`
              : `${cloud ? 'Email isn’t available right now' : 'Email isn’t set up'}, so you’ll get a link to copy and send yourself. It works once and expires in ${INVITE_DAYS} days.${cloud ? '' : ' Email is sent once the server has SMTP or a Resend key set up.'}`}
          </p>

          <Form ref={formRef} method="post" action={action} className="mt-3 flex flex-wrap items-end gap-2">
            <input type="hidden" name="intent" value="invite" />
            <label htmlFor={emailId} className="min-w-56 flex-1">
              <span className="mb-1 block text-[12px] text-devr-elements-textSecondary">Email</span>
              <input
                id={emailId}
                name="email"
                type="email"
                required
                autoComplete="off"
                placeholder="name@company.com"
                aria-describedby={helpId}
                className={classNames(inputClass, 'h-9 text-[13.5px]')}
              />
            </label>
            <label htmlFor={roleId}>
              <span className="mb-1 block text-[12px] text-devr-elements-textSecondary">Role</span>
              <select
                id={roleId}
                name="role"
                defaultValue={defaultRole}
                className={classNames(inputClass, 'h-9 w-40 text-[13.5px]')}
              >
                {roles.map((role) => (
                  <option key={role}>{role}</option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              disabled={busy}
              className="h-9 rounded-[10px] bg-accent-500 px-4 text-[13px] font-medium text-onaccent hover:bg-accent-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60 focus-visible:ring-offset-2 disabled:opacity-60"
            >
              {emailReady ? 'Send invite' : 'Create invite link'}
            </button>
          </Form>

          {link ? (
            <div
              role="status"
              className="mt-3 rounded-[12px] border border-accent-500/30 bg-accent-500/5 p-3 dark:bg-accent-500/10"
            >
              <p className="text-[13px] font-medium text-devr-elements-textPrimary">
                Invite link{linkFor ? ` for ${linkFor}` : ''}
              </p>
              <p className="mt-0.5 text-[12px] text-devr-elements-textSecondary">
                Send it to them yourself. Anyone with this link can join once, so share it only with them.
              </p>
              <div className="mt-2 flex gap-2">
                <input
                  ref={linkRef}
                  readOnly
                  value={link}
                  aria-label="Invite link"
                  onFocus={(event) => event.currentTarget.select()}
                  className={classNames(inputClass, 'h-9 flex-1 font-mono text-[12px]')}
                />
                <button
                  type="button"
                  onClick={() => void copy(link, 'the invite link')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-accent-500 px-3.5 text-[13px] font-medium text-onaccent hover:bg-accent-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/60"
                >
                  <span className="i-ph:copy" aria-hidden="true" /> Copy link
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {invites.length > 0 ? (
        <section
          aria-label="Invites waiting to be accepted"
          className="overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1"
        >
          <h3 className="border-b border-devr-elements-borderColor px-4 py-2.5 text-[11.5px] font-medium uppercase tracking-wide text-devr-elements-textTertiary">
            Invited · {invites.length}
          </h3>
          <ul>
            {invites.map((invite) => (
              <li
                key={invite.id}
                className="flex flex-wrap items-center gap-3 border-b border-devr-elements-borderColor px-4 py-2.5 text-[13px] last:border-0"
              >
                <span className="i-ph:envelope-simple text-[18px] text-devr-elements-textTertiary" aria-hidden />
                <div className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-devr-elements-textPrimary">{invite.email}</span>
                  <span className="text-[12px] text-devr-elements-textTertiary">
                    {invite.role} · {invite.emailed ? 'emailed' : 'link created'} <TimeAgo value={invite.sentAt} />
                    {invite.invitedBy ? ` by ${invite.invitedBy}` : ''}
                  </span>
                </div>
                <span
                  className={classNames(
                    'rounded-full px-2 py-0.5 text-[11px] font-semibold',
                    invite.status === 'pending'
                      ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : 'bg-devr-elements-background-depth-3 text-devr-elements-textSecondary',
                  )}
                >
                  {invite.status === 'pending' ? 'Waiting to join' : 'Expired'}
                </span>
                {canInvite ? (
                  <div className="flex gap-1.5">
                    <Form method="post" action={action}>
                      <input type="hidden" name="intent" value="resend-invite" />
                      <input type="hidden" name="id" value={invite.id} />
                      <button
                        type="submit"
                        disabled={busy}
                        className={smallButton}
                        aria-label={`${emailReady ? 'Send the invite again to' : 'Create a new invite link for'} ${invite.email}`}
                      >
                        {emailReady ? 'Send again' : 'New link'}
                      </button>
                    </Form>
                    <Form method="post" action={action}>
                      <input type="hidden" name="intent" value="revoke-invite" />
                      <input type="hidden" name="id" value={invite.id} />
                      <button
                        type="submit"
                        disabled={busy}
                        className={classNames(smallButton, 'text-red-600 dark:text-red-400')}
                        aria-label={`Cancel the invite for ${invite.email}`}
                      >
                        Cancel invite
                      </button>
                    </Form>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
