import { useEffect, useId, useRef, useState } from 'react';
import { useFetcher } from 'react-router';
import { toast as notify } from 'react-toastify';
import { FieldError, inputClass, primaryButton, secondaryButton } from '~/components/settings/ui';
import { Dialog, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { classNames } from '~/utils/classNames';

/*
 * Team → Members → Invite: an email and a role. The Team page's own action
 * creates the invite (and emails it when email is set up); the dialog then
 * shows the one-time link to copy.
 */

export interface InviteResult {
  error?: string;
  inviteLink?: string;
  inviteEmail?: string;
  inviteEmailed?: boolean;
}

export const DIALOG_PANEL =
  'max-h-[90vh] w-[min(480px,calc(100vw-2rem))] overflow-y-auto !rounded-[20px] !bg-devr-elements-background-depth-1 p-6';

/** A one-time link with a Copy button: invite links and password reset links. */
export function CopyLink({ link, label }: { link: string; label: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex gap-2">
      <input
        readOnly
        value={link}
        aria-label={label}
        className={classNames(inputClass, 'min-w-0 flex-1 font-mono text-[12.5px]')}
        onFocus={(event) => event.currentTarget.select()}
      />
      <button
        type="button"
        className={classNames(secondaryButton, 'h-10 shrink-0')}
        onClick={() => {
          void navigator.clipboard
            .writeText(link)
            .then(() => {
              setCopied(true);
              notify.success('Link copied');
            })
            .catch(() => notify.error('Could not copy. Select the link and copy it yourself.'));
        }}
      >
        <span aria-hidden="true" className={copied ? 'i-ph:check' : 'i-ph:copy'} />
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/** What the person who was just invited gets, and the link to pass on. */
export function InviteSent({
  result,
  manyTeams = false,
}: {
  result: Required<Pick<InviteResult, 'inviteLink'>> & InviteResult;

  /**
   * Devr Cloud: the person may already have an account in another team. Said for every
   * invite, so it never tells whether this address has one.
   */
  manyTeams?: boolean;
}) {
  return (
    <div className="rounded-[14px] border border-green-500/30 bg-green-500/5 p-4">
      <p className="flex items-start gap-2 text-[13.5px] text-devr-elements-textPrimary">
        <span aria-hidden="true" className="i-ph:check-circle-fill mt-0.5 shrink-0 text-[16px] text-green-600" />
        <span>
          {result.inviteEmailed ? (
            <>
              We’re emailing the invite to <strong className="font-semibold">{result.inviteEmail}</strong>. You can also
              copy the link and send it yourself.
            </>
          ) : (
            <>
              Invite link for <strong className="font-semibold">{result.inviteEmail}</strong>. Send it to them yourself.
            </>
          )}{' '}
          It works once and expires in 7 days.
        </span>
      </p>
      <div className="mt-3">
        <CopyLink link={result.inviteLink} label="Invite link" />
      </div>
      {manyTeams ? (
        <p className="mt-3 text-[12.5px] leading-snug text-devr-elements-textSecondary">
          An account can be in one team. If they already use Devr with this email in another team, they can’t join with
          it: the link tells them so, and you can invite a different email address of theirs.
        </p>
      ) : null}
    </div>
  );
}

export function InviteDialog({
  open,
  onClose,
  manyTeams = false,
}: {
  open: boolean;
  onClose: () => void;
  manyTeams?: boolean;
}) {
  const fetcher = useFetcher<InviteResult>({ key: 'team-invite' });
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [sent, setSent] = useState<InviteResult | null>(null);
  const [problem, setProblem] = useState<string>();
  const handled = useRef<InviteResult | undefined>(undefined);
  const id = useId();
  const busy = fetcher.state !== 'idle';

  // Each opening starts with an empty form.
  useEffect(() => {
    if (open) {
      setEmail('');
      setRole('member');
      setSent(null);
      setProblem(undefined);
    }
  }, [open]);

  useEffect(() => {
    const data = fetcher.data;

    if (fetcher.state !== 'idle' || !data || handled.current === data) {
      return;
    }

    handled.current = data;

    if (data.error) {
      setProblem(data.error);
    } else if (data.inviteLink) {
      setSent(data);
      notify.success(`Invite created for ${data.inviteEmail}`);
    }
  }, [fetcher.state, fetcher.data]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setProblem('Enter a valid email address.');
      return;
    }

    fetcher.submit({ intent: 'invite', email: email.trim(), role }, { method: 'post', action: '/team' });
  };

  return (
    <DialogRoot open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <Dialog onClose={onClose} className={DIALOG_PANEL}>
        <DialogTitle className="pr-8 text-[19px] font-semibold tracking-[-0.02em]">
          {sent ? 'Invite ready' : 'Invite someone'}
        </DialogTitle>
        <DialogDescription className="text-[13.5px]">
          {sent
            ? 'They set a password with this link and join the team.'
            : 'They get a link to set a password and join. Links work once and expire in 7 days.'}
        </DialogDescription>

        {sent?.inviteLink ? (
          <div className="mt-5">
            <InviteSent result={{ ...sent, inviteLink: sent.inviteLink }} manyTeams={manyTeams} />
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  setSent(null);
                  setEmail('');
                }}
              >
                Invite another
              </button>
              <button type="button" className={primaryButton} onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="mt-5">
            <label htmlFor={`${id}-email`} className="text-[13px] font-medium text-devr-elements-textSecondary">
              Email
            </label>
            <input
              id={`${id}-email`}
              type="email"
              autoFocus
              autoComplete="off"
              placeholder="name@company.com"
              value={email}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? `${id}-error` : undefined}
              onChange={({ target }) => {
                setEmail(target.value);
                setProblem(undefined);
              }}
              className={classNames(inputClass, 'mt-1.5')}
            />
            <FieldError id={`${id}-error`} message={problem} />

            <fieldset className="mt-4">
              <legend className="text-[13px] font-medium text-devr-elements-textSecondary">Role</legend>
              <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
                {(
                  [
                    ['member', 'Member', 'Creates, opens and edits every team project.'],
                    ['admin', 'Admin', 'Also invites people, removes access and manages connections.'],
                  ] as const
                ).map(([value, label, help]) => (
                  <label
                    key={value}
                    className={classNames(
                      'flex cursor-pointer gap-2.5 rounded-[12px] border p-3 transition-colors',
                      role === value
                        ? 'border-accent-500 bg-accent-500/5'
                        : 'border-devr-elements-borderColor hover:bg-devr-elements-background-depth-2',
                    )}
                  >
                    <input
                      type="radio"
                      name="role"
                      value={value}
                      checked={role === value}
                      onChange={() => setRole(value)}
                      className="mt-0.5 accent-accent-500"
                    />
                    <span>
                      <span className="block text-[13.5px] font-medium text-devr-elements-textPrimary">{label}</span>
                      <span className="mt-0.5 block text-[12.5px] leading-snug text-devr-elements-textSecondary">
                        {help}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="mt-6 flex justify-end gap-2">
              <button type="button" className={secondaryButton} onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className={primaryButton} disabled={busy}>
                {busy ? 'Creating…' : 'Create invite'}
              </button>
            </div>
          </form>
        )}
      </Dialog>
    </DialogRoot>
  );
}
