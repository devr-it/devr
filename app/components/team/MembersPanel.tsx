import { Content, Item, Portal, Root, Separator, Trigger } from '@radix-ui/react-dropdown-menu';
import { useMemo, useState } from 'react';
import { useHydrated } from 'remix-utils/use-hydrated';
import { PillSelect } from './PillSelect';
import { focusRing, inputClass, primaryButton, quietButton, StatusPill } from '~/components/settings/ui';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { PersonAvatar } from '~/components/ui/PersonAvatar';
import { TimeAgo } from '~/components/ui/TimeAgo';
import { roleLabel } from '~/lib/team/roles';
import {
  EMPTY_MEMBER_FILTER,
  expiresIn,
  filterInvites,
  filterMembers,
  isFiltered,
  memberPermissions,
  type MemberFilter,
  type RoleFilter,
  type StatusFilter,
} from '~/lib/team/team-page';
import { stableDate } from '~/lib/team/time-ago';
import { classNames } from '~/utils/classNames';

/*
 * Team → Members: everyone with an account and every pending invite, with search,
 * role and status filters. Admins change roles and access from each row; every
 * change goes through the Team page's action (`act`), and anything that takes
 * access away asks first.
 */

export interface TeamMember {
  id: string;
  email: string;
  name: string;
  role: 'owner' | 'admin' | 'member';
  disabled: boolean;
  created_at: string;
  last_login_at: string | null;
}

export interface TeamInvite {
  email: string;
  role: 'owner' | 'admin' | 'member';
  expires_at: string;
  created_at: string;
}

export type TeamAct = (fields: Record<string, string>) => void;

const menuItemClass =
  'flex cursor-pointer items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px] text-devr-elements-textPrimary outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-devr-elements-background-depth-2';

const menuListClass =
  'z-[250] min-w-[230px] rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-1 shadow-[var(--studio-shadow-lg)]';

function RoleBadge({ role }: { role: string }) {
  return (
    <span
      className={classNames(
        'inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[12px] font-medium',
        role === 'owner'
          ? 'bg-accent-500/12 text-accent-700 dark:text-accent-300'
          : 'bg-devr-elements-background-depth-3 text-devr-elements-textSecondary',
      )}
    >
      {role === 'owner' ? <span aria-hidden="true" className="i-ph:crown-simple-fill text-[12px]" /> : null}
      {roleLabel(role)}
    </span>
  );
}

function RowMenu({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Root modal={false}>
      <Trigger asChild>
        <button
          type="button"
          aria-label={label}
          className={classNames(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-devr-elements-textSecondary transition-colors hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary data-[state=open]:bg-devr-elements-background-depth-3',
            focusRing,
          )}
        >
          <span aria-hidden="true" className="i-ph:dots-three-bold text-[18px]" />
        </button>
      </Trigger>
      <Portal>
        <Content align="end" sideOffset={6} className={menuListClass}>
          {children}
        </Content>
      </Portal>
    </Root>
  );
}

function MenuEntry({
  icon,
  label,
  onSelect,
  danger = false,
}: {
  icon: string;
  label: string;
  onSelect: () => void;
  danger?: boolean;
}) {
  return (
    <Item onSelect={onSelect} className={classNames(menuItemClass, danger && '!text-red-600 dark:!text-red-400')}>
      <span
        aria-hidden="true"
        className={classNames(icon, 'text-[16px]', danger ? 'text-current' : 'text-devr-elements-textSecondary')}
      />
      {label}
    </Item>
  );
}

function SubHeading({ children, count }: { children: string; count: number }) {
  return (
    <div className="flex items-center gap-2 border-b border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-4 py-2 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-devr-elements-textTertiary sm:px-5">
      {children}
      <span className="tabular-nums font-medium">{count}</span>
    </div>
  );
}

function InviteRow({ invite, act, busy }: { invite: TeamInvite; act: TeamAct; busy: boolean }) {
  const hydrated = useHydrated();

  const revoke = async () => {
    const confirmed = await confirmAction({
      title: 'Cancel this invite?',
      description: `The link sent to ${invite.email} stops working. You can invite them again later.`,
      confirmLabel: 'Cancel invite',
      destructive: true,
    });

    if (confirmed) {
      act({ intent: 'revoke-invite', email: invite.email });
    }
  };

  return (
    <li className="flex items-center gap-3 border-b border-devr-elements-borderColor px-4 py-3 last:border-b-0 sm:px-5">
      <span
        aria-hidden="true"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-dashed border-devr-elements-borderColor text-devr-elements-textTertiary"
      >
        <span className="i-ph:envelope-simple text-[16px]" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-medium text-devr-elements-textPrimary">{invite.email}</div>
        <div className="mt-0.5 truncate text-[12.5px] text-devr-elements-textTertiary">
          <span className="md:hidden">{roleLabel(invite.role)} · </span>
          <span title={hydrated ? new Date(invite.expires_at).toLocaleString() : undefined}>
            {hydrated ? expiresIn(invite.expires_at, Date.now()) : `expires ${stableDate(invite.expires_at)}`}
          </span>
        </div>
      </div>
      <div className="hidden w-[132px] shrink-0 text-[12.5px] text-devr-elements-textTertiary lg:block">
        Sent <TimeAgo value={invite.created_at} exactOnHover />
      </div>
      <div className="hidden w-[92px] shrink-0 md:block">
        <StatusPill tone="neutral">Invited</StatusPill>
      </div>
      <div className="hidden w-[112px] shrink-0 justify-end md:flex">
        <RoleBadge role={invite.role} />
      </div>
      <RowMenu label={`Invite actions for ${invite.email}`}>
        <MenuEntry
          icon="i-ph:paper-plane-tilt"
          label="Send a new link"
          onSelect={() => !busy && act({ intent: 'invite', email: invite.email, role: invite.role })}
        />
        <Separator className="my-1 h-px bg-devr-elements-borderColor" />
        <MenuEntry icon="i-ph:x-circle" label="Cancel invite" danger onSelect={() => void revoke()} />
      </RowMenu>
    </li>
  );
}

function MemberRow({
  member,
  viewer,
  act,
  busy,
  onMakeOwner,
}: {
  member: TeamMember;
  viewer: { id: string; role: string };
  act: TeamAct;
  busy: boolean;
  onMakeOwner: (memberId: string) => void;
}) {
  const can = memberPermissions(viewer, member);
  const isYou = member.id === viewer.id;

  const changeRole = async (role: string) => {
    if (role === member.role) {
      return;
    }

    const toAdmin = role === 'admin';

    const confirmed = await confirmAction({
      title: toAdmin ? `Make ${member.name} an admin?` : `Make ${member.name} a member?`,
      description: toAdmin
        ? 'Admins can invite people, remove access and manage the workspace’s connections.'
        : 'They keep access to every team project but can no longer manage people or connections.',
      confirmLabel: toAdmin ? 'Make admin' : 'Make member',
    });

    if (confirmed) {
      act({ intent: toAdmin ? 'make-admin' : 'make-member', memberId: member.id });
    }
  };

  const removeAccess = async () => {
    const confirmed = await confirmAction({
      title: `Remove ${member.name}’s access?`,
      description: 'They are signed out everywhere and can’t sign in again. Their projects stay with the team.',
      confirmLabel: 'Remove access',
      destructive: true,
    });

    if (confirmed) {
      act({ intent: 'disable', memberId: member.id });
    }
  };

  const signOut = async () => {
    const confirmed = await confirmAction({
      title: `Sign ${member.name} out everywhere?`,
      description: 'They keep access and can sign in again.',
      confirmLabel: 'Sign out everywhere',
    });

    if (confirmed) {
      act({ intent: 'signout-member', memberId: member.id });
    }
  };

  const status = member.disabled ? (
    <StatusPill tone="bad">No access</StatusPill>
  ) : (
    <StatusPill tone="good">Active</StatusPill>
  );

  const roleControl = can.changeRole ? (
    <PillSelect
      aria-label={`Role for ${member.name}`}
      value={member.role}
      disabled={busy}
      onChange={({ target }) => void changeRole(target.value)}
    >
      <option value="member">Member</option>
      <option value="admin">Admin</option>
    </PillSelect>
  ) : (
    <RoleBadge role={member.role} />
  );

  return (
    <li className="flex items-center gap-3 border-b border-devr-elements-borderColor px-4 py-3 last:border-b-0 sm:px-5">
      <PersonAvatar
        name={member.name}
        photoUrl={null}
        className={classNames('h-9 w-9 text-[12px]', member.disabled && 'opacity-50')}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={classNames(
              'truncate text-[14px] font-medium',
              member.disabled ? 'text-devr-elements-textTertiary' : 'text-devr-elements-textPrimary',
            )}
          >
            {member.name}
          </span>
          {isYou ? (
            <span className="shrink-0 text-[12px] font-normal text-devr-elements-textTertiary">(you)</span>
          ) : null}
        </div>
        <div className="truncate text-[12.5px] text-devr-elements-textTertiary">{member.email}</div>
        {/* Small screens: role, status and last sign-in under the name. */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 md:hidden">
          {roleControl}
          {status}
        </div>
      </div>

      <div className="hidden w-[132px] shrink-0 text-[12.5px] text-devr-elements-textTertiary lg:block">
        {member.last_login_at ? (
          <span>
            Active <TimeAgo value={member.last_login_at} exactOnHover />
          </span>
        ) : (
          'Never signed in'
        )}
      </div>
      <div className="hidden w-[92px] shrink-0 md:block">{status}</div>
      <div className="hidden w-[112px] shrink-0 justify-end md:flex">{roleControl}</div>

      {can.manage ? (
        <RowMenu label={`Actions for ${member.name}`}>
          {can.resetPassword ? (
            <MenuEntry
              icon="i-ph:key"
              label="Create password reset link"
              onSelect={() => act({ intent: 'reset-password', memberId: member.id })}
            />
          ) : null}
          {can.signOut ? (
            <MenuEntry icon="i-ph:sign-out" label="Sign out everywhere" onSelect={() => void signOut()} />
          ) : null}
          {can.makeOwner ? (
            <MenuEntry icon="i-ph:crown-simple" label="Make owner…" onSelect={() => onMakeOwner(member.id)} />
          ) : null}
          {can.removeAccess ? (
            <>
              <Separator className="my-1 h-px bg-devr-elements-borderColor" />
              <MenuEntry icon="i-ph:user-minus" label="Remove access" danger onSelect={() => void removeAccess()} />
            </>
          ) : null}
          {can.restoreAccess ? (
            <MenuEntry
              icon="i-ph:user-check"
              label="Restore access"
              onSelect={() => act({ intent: 'enable', memberId: member.id })}
            />
          ) : null}
        </RowMenu>
      ) : (
        <span aria-hidden="true" className="w-8 shrink-0" />
      )}
    </li>
  );
}

export function MembersPanel({
  viewer,
  members,
  invites,
  act,
  busy,
  onInvite,
  onMakeOwner,
}: {
  viewer: { id: string; role: string };
  members: TeamMember[];
  invites: TeamInvite[];
  act: TeamAct;
  busy: boolean;
  onInvite: () => void;
  onMakeOwner: (memberId: string) => void;
}) {
  const [filter, setFilter] = useState<MemberFilter>(EMPTY_MEMBER_FILTER);
  const shownMembers = useMemo(() => filterMembers(members, filter), [members, filter]);
  const shownInvites = useMemo(() => filterInvites(invites, filter), [invites, filter]);
  const active = members.filter((member) => !member.disabled).length;
  const filtered = isFiltered(filter);
  const nothing = shownMembers.length === 0 && shownInvites.length === 0;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">Members</h2>
          <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">
            {active} with access
            {invites.length > 0 ? ` · ${invites.length} invite${invites.length === 1 ? '' : 's'} pending` : ''}
          </p>
        </div>
        <button type="button" className={primaryButton} onClick={onInvite}>
          <span aria-hidden="true" className="i-ph:user-plus text-[15px]" /> Invite
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-[1_1_220px]">
          <span
            aria-hidden="true"
            className="i-ph:magnifying-glass pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-devr-elements-textTertiary"
          />
          <input
            type="search"
            value={filter.query}
            onChange={({ target }) => setFilter((current) => ({ ...current, query: target.value }))}
            placeholder="Search by name or email"
            aria-label="Search members"
            className={classNames(inputClass, 'h-9 rounded-full pl-9 text-[13.5px]')}
          />
        </div>
        <div className="flex gap-2">
          <PillSelect
            aria-label="Filter by role"
            value={filter.role}
            onChange={({ target }) => setFilter((current) => ({ ...current, role: target.value as RoleFilter }))}
          >
            <option value="all">All roles</option>
            <option value="owner">Owner</option>
            <option value="admin">Admins</option>
            <option value="member">Members</option>
          </PillSelect>
          <PillSelect
            aria-label="Filter by status"
            value={filter.status}
            onChange={({ target }) => setFilter((current) => ({ ...current, status: target.value as StatusFilter }))}
          >
            <option value="all">Any status</option>
            <option value="active">Active</option>
            <option value="invited">Invited</option>
            <option value="disabled">No access</option>
          </PillSelect>
        </div>
      </div>

      <div className="mt-4 overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-sm)]">
        {nothing ? (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <span aria-hidden="true" className="i-ph:users-three text-[28px] text-devr-elements-textTertiary" />
            <p className="mt-2 text-[14px] font-medium text-devr-elements-textPrimary">Nobody matches</p>
            <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">Try another name, role or status.</p>
            {filtered ? (
              <button
                type="button"
                className={classNames(quietButton, 'mt-3')}
                onClick={() => setFilter(EMPTY_MEMBER_FILTER)}
              >
                Clear filters
              </button>
            ) : null}
          </div>
        ) : null}

        {shownInvites.length > 0 ? (
          <section aria-label="Pending invites">
            <SubHeading count={shownInvites.length}>Pending invites</SubHeading>
            <ul>
              {shownInvites.map((invite) => (
                <InviteRow key={invite.email} invite={invite} act={act} busy={busy} />
              ))}
            </ul>
          </section>
        ) : null}

        {shownMembers.length > 0 ? (
          <section aria-label="People with an account">
            {shownInvites.length > 0 ? <SubHeading count={shownMembers.length}>Members</SubHeading> : null}
            <ul>
              {shownMembers.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  viewer={viewer}
                  act={act}
                  busy={busy}
                  onMakeOwner={onMakeOwner}
                />
              ))}
            </ul>
          </section>
        ) : null}
      </div>

      <p className="mt-3 px-1 text-[12.5px] text-devr-elements-textTertiary">
        Members can create, open and edit every team project. Only a project’s owner or an admin can delete it. Admins
        can also invite people and remove access.
      </p>
    </div>
  );
}
