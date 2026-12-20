import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { TeamAct, TeamInvite, TeamMember } from './MembersPanel';
import { PillSelect } from './PillSelect';
import { oauthStartHref, ProviderMark } from './ProviderButtons';
import { focusRing, Group, inputClass, primaryButton, Row, secondaryButton } from '~/components/settings/ui';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { PersonAvatar } from '~/components/ui/PersonAvatar';
import { LocalDateTime } from '~/components/ui/TimeAgo';
import { OAUTH_PROVIDER_LABELS, type HandoverConfirmation, type OAuthProvider } from '~/lib/team/oauth';
import { isOwnerRole, roleLabel } from '~/lib/team/roles';
import { classNames } from '~/utils/classNames';

/*
 * Team → Organization: the settings that belong to the whole team rather than
 * one person: who owns it, where its keys and apps live, and (owner only)
 * handing ownership to someone else.
 */

/** What the owner decides: on Devr Cloud the organization's plan; on a self-hosted server how AI is paid for. */
const ownerDuty = (platformRuns: boolean) =>
  platformRuns ? 'decides the organization’s plan' : 'decides how AI is paid for';

function HandOver({
  candidates,
  act,
  busy,
  transferTo,
  onTransferTo,
  duty,
  confirmation,
}: {
  confirmation: HandoverConfirmation;
  duty: string;
  candidates: TeamMember[];
  act: TeamAct;
  busy: boolean;
  transferTo: string;
  onTransferTo: (memberId: string) => void;
}) {
  const id = useId();
  const [password, setPassword] = useState('');
  const box = useRef<HTMLFormElement>(null);
  const chosen = candidates.find((member) => member.id === transferTo);
  const withPassword = confirmation.method === 'password';
  const ready = confirmation.method === 'password' ? password !== '' : confirmation.confirmed;

  // Coming from a member's "Make owner…": bring the form into view, ready for the password.
  useEffect(() => {
    if (transferTo && box.current) {
      box.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
      box.current.querySelector<HTMLInputElement>('input[type=password]')?.focus({ preventScroll: true });
    }
  }, [transferTo]);

  if (candidates.length === 0) {
    return (
      <p className="px-5 py-4 text-[13px] text-devr-elements-textSecondary">
        Invite someone first: ownership can go to anyone on the team who has access.
      </p>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();

    if (!chosen || !ready) {
      return;
    }

    const confirmed = await confirmAction({
      title: `Make ${chosen.name} the owner?`,
      description: `${chosen.name} ${duty} and who owns the organization next. You stay on as an admin and can’t undo this yourself.`,
      confirmLabel: 'Hand over ownership',
      destructive: true,
    });

    if (confirmed) {
      act({ intent: 'transfer-owner', memberId: chosen.id, ...(withPassword ? { password } : {}) });
      setPassword('');
    }
  };

  return (
    <form ref={box} onSubmit={(event) => void submit(event)} className="px-5 py-4">
      <p className="text-[13px] text-devr-elements-textSecondary">
        The new owner {duty} and who owns the organization next. You stay on as an admin.{' '}
        {confirmation.method === 'password' ? 'Enter your password to confirm.' : <HowToConfirm {...confirmation} />}
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <label className="block min-w-0">
          <span className="mb-1.5 block text-[13px] font-medium text-devr-elements-textSecondary">New owner</span>
          <PillSelect wide id={`${id}-member`} value={transferTo} onChange={({ target }) => onTransferTo(target.value)}>
            <option value="">Choose someone</option>
            {candidates.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name} ({roleLabel(member.role).toLowerCase()})
              </option>
            ))}
          </PillSelect>
        </label>
        {confirmation.method === 'password' ? (
          <label className="block min-w-0">
            <span className="mb-1.5 block text-[13px] font-medium text-devr-elements-textSecondary">Your password</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={({ target }) => setPassword(target.value)}
              className={inputClass}
            />
          </label>
        ) : (
          <div className="flex min-w-0 flex-wrap gap-2">
            {confirmation.confirmed ? (
              <span role="status" className="flex h-10 items-center gap-2 text-[13px] text-devr-elements-textPrimary">
                <span aria-hidden="true" className="i-ph:check-circle-fill text-[16px] text-green-600" />
                Confirmed it’s you
              </span>
            ) : chosen ? (
              confirmation.providers.map((provider) => (
                <a
                  key={provider}
                  href={oauthStartHref(provider, {
                    next: `/team?tab=organization&owner=${encodeURIComponent(chosen.id)}`,
                    intent: 'confirm',
                  })}
                  className={classNames(secondaryButton, 'h-10')}
                >
                  <ProviderMark provider={provider} className="h-4 w-4 shrink-0" />
                  Confirm with {OAUTH_PROVIDER_LABELS[provider]}
                </a>
              ))
            ) : null}
          </div>
        )}
        <button type="submit" className={classNames(primaryButton, 'h-10')} disabled={busy || !chosen || !ready}>
          Hand over
        </button>
      </div>
    </form>
  );
}

/** For an owner with no password: what to press, in words. */
function HowToConfirm({ providers, confirmed }: { providers: readonly OAuthProvider[]; confirmed: boolean }) {
  if (confirmed) {
    return <>You confirmed it’s you. Hand over in the next few minutes, or you’ll need to confirm again.</>;
  }

  if (providers.length === 0) {
    return (
      <>
        First{' '}
        <a href="/forgot" className="text-accent-500 hover:underline">
          set a password
        </a>
        , then come back here and confirm with it.
      </>
    );
  }

  const names = providers.map((provider) => OAUTH_PROVIDER_LABELS[provider]).join(' or ');

  return <>Choose the new owner, then sign in with {names} again to confirm it’s you.</>;
}

function LinkRow({
  href,
  icon,
  label,
  description,
}: {
  href: string;
  icon: string;
  label: string;
  description: string;
}) {
  return (
    <Link
      to={href}
      className={classNames(
        'flex items-center gap-3 border-b border-devr-elements-borderColor px-5 py-4 transition-colors last:border-b-0 hover:bg-devr-elements-background-depth-2',
        focusRing,
        'focus-visible:ring-offset-0 focus-visible:ring-inset',
      )}
    >
      <span
        aria-hidden="true"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-devr-elements-background-depth-2 text-devr-elements-textSecondary"
      >
        <span className={classNames(icon, 'text-[18px]')} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium text-devr-elements-textPrimary">{label}</span>
        <span className="mt-0.5 block text-[13px] text-devr-elements-textSecondary">{description}</span>
      </span>
      <span aria-hidden="true" className="i-ph:caret-right shrink-0 text-devr-elements-textTertiary" />
    </Link>
  );
}

export function OrganizationPanel({
  platformRuns = false,
  viewer,
  orgName,
  members,
  invites,
  act,
  busy,
  transferTo,
  onTransferTo,
  confirmation = null,
}: {
  /** Devr Cloud: the platform runs AI, hosting and keys, so there is nothing about them here. */
  platformRuns?: boolean;
  viewer: { id: string; role: string };

  /** The organization's name, or null where organizations have no name (one-team servers). */
  orgName: string | null;
  members: TeamMember[];
  invites: TeamInvite[];
  act: TeamAct;
  busy: boolean;
  transferTo: string;
  onTransferTo: (memberId: string) => void;

  /** How the owner confirms a handover; null for everyone else. */
  confirmation?: HandoverConfirmation | null;
}) {
  const owner = members.find((member) => member.role === 'owner');
  const active = members.filter((member) => !member.disabled);
  const admins = active.filter((member) => member.role !== 'member').length;

  const since = members.reduce<string | null>(
    (earliest, member) => (!earliest || member.created_at < earliest ? member.created_at : earliest),
    null,
  );

  const candidates = active.filter((member) => member.id !== viewer.id && member.role !== 'owner');

  return (
    <div>
      <Group title="Organization">
        <Row label="Name" description="Shown to everyone in your team, and on invitations.">
          {!orgName ? (
            <span className="text-[13.5px] text-devr-elements-textTertiary">Not named</span>
          ) : isOwnerRole(viewer.role) ? (
            <TeamNameForm name={orgName} act={act} busy={busy} />
          ) : (
            <span className="text-[13.5px] font-medium text-devr-elements-textPrimary">{orgName}</span>
          )}
        </Row>
        <Row
          label="Owner"
          description={`${ownerDuty(platformRuns).replace(/^./, (first) => first.toUpperCase())} and who owns the organization next.`}
        >
          {owner ? (
            <span className="flex min-w-0 items-center gap-2.5">
              <PersonAvatar name={owner.name} photoUrl={null} className="h-7 w-7 text-[11px]" />
              <span className="min-w-0 text-[13.5px]">
                <span className="block truncate font-medium text-devr-elements-textPrimary">
                  {owner.name}
                  {owner.id === viewer.id ? (
                    <span className="font-normal text-devr-elements-textTertiary"> (you)</span>
                  ) : null}
                </span>
              </span>
            </span>
          ) : (
            <span className="text-[13.5px] text-devr-elements-textTertiary">Nobody</span>
          )}
        </Row>
        <Row
          label="People"
          description={
            since ? (
              <>
                Since <LocalDateTime value={since} />
              </>
            ) : undefined
          }
        >
          <span className="text-right text-[13.5px] text-devr-elements-textSecondary">
            {active.length} with access · {admins} {admins === 1 ? 'admin' : 'admins'}
            {invites.length > 0 ? ` · ${invites.length} invited` : ''}
          </span>
        </Row>
      </Group>

      {platformRuns ? null : (
        <Group title="Workspace" description="Keys and hosting shared by everyone on the team.">
          <LinkRow
            href="/workspace-keys"
            icon="i-ph:key"
            label="Workspace keys"
            description="AI, GitHub, email and other service keys the team shares."
          />
          <LinkRow
            href="/settings/hosting"
            icon="i-ph:rocket-launch"
            label="Where your apps go"
            description="Where apps run, and where their code and data are kept."
          />
        </Group>
      )}

      <Group title="Hand over ownership">
        {isOwnerRole(viewer.role) ? (
          <HandOver
            duty={ownerDuty(platformRuns)}
            candidates={candidates}
            act={act}
            busy={busy}
            transferTo={transferTo}
            onTransferTo={onTransferTo}
            confirmation={confirmation ?? { method: 'password' }}
          />
        ) : (
          <Row
            label="Only the owner can do this"
            description={owner ? `Ask ${owner.name} if the organization should have a new owner.` : undefined}
          >
            <a
              href={owner ? `mailto:${owner.email}` : undefined}
              className={classNames(secondaryButton, !owner && 'hidden')}
            >
              Email the owner
            </a>
          </Row>
        )}
      </Group>
    </div>
  );
}

/** The owner renames the organization in place; saving sends the 'rename-team' action. */
function TeamNameForm({ name, act, busy }: { name: string; act: TeamAct; busy: boolean }) {
  const [draft, setDraft] = useState(name);
  const trimmed = draft.trim();

  useEffect(() => setDraft(name), [name]);

  return (
    <form
      className="flex w-full min-w-0 items-center gap-2 sm:w-auto"
      onSubmit={(event) => {
        event.preventDefault();

        if (trimmed && trimmed !== name) {
          act({ intent: 'rename-team', name: trimmed });
        }
      }}
    >
      <input
        aria-label="Team name"
        value={draft}
        maxLength={80}
        required
        onChange={(event) => setDraft(event.target.value)}
        className={classNames(inputClass, 'h-9 min-w-0 flex-1 sm:w-56')}
      />
      <button
        type="submit"
        className={classNames(secondaryButton, 'h-9')}
        disabled={busy || !trimmed || trimmed === name}
      >
        Save
      </button>
    </form>
  );
}
