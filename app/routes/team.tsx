import { useState } from 'react';
import { Form, Link, redirect, useActionData, useLoaderData, useNavigation, useSearchParams } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { ConnectionsOverview } from '~/components/team/ConnectionsOverview';
import {
  FormError,
  FormNotice,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '~/components/team/TeamShell';
import { PersonAvatar } from '~/components/ui/PersonAvatar';
import { emailBaseUrl, mailContext } from '~/lib/.server/email';
import { sendMemberChange, sendPasswordChanged, sendTeamInvite } from '~/lib/.server/email/account-mail';
import { connectionStatuses } from '~/lib/.server/hosting/service';
import {
  changeOwnPassword,
  createInvite,
  createPasswordReset,
  listSessions,
  listTeam,
  revokeInvite,
  revokeOtherSessions,
  revokeSession,
  signOutMember,
  transferOwnership,
  updateMember,
  type MemberChange,
  type TeamUser,
} from '~/lib/.server/team/auth';
import { MIN_PASSWORD_LENGTH } from '~/lib/.server/team/password';
import { listAudit, requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { listWorkspaceKeys } from '~/lib/.server/team/workspace-keys';
import { AUDIT_LABELS, type AuditAction } from '~/lib/team/audit';
import { connectionOverview } from '~/lib/team/connections-overview';
import { isAdminRole, isOwnerRole, roleLabel } from '~/lib/team/roles';
import { classNames } from '~/utils/classNames';

export const meta: MetaFunction = () => [{ title: 'Team · Devr' }];

function requireUser(context: LoaderFunctionArgs['context']): TeamUser {
  const user = context.teamUser;

  if (!user) {
    throw redirect('/login?next=/team');
  }

  return user;
}

function publicOrigin(request: Request): string {
  const url = new URL(request.url);
  const host = request.headers.get('X-Forwarded-Host')?.split(',')[0].trim() || request.headers.get('Host') || url.host;
  const proto = request.headers.get('X-Forwarded-Proto')?.split(',')[0].trim() || url.protocol.replace(':', '');

  return `${proto}://${host}`;
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const user = requireUser(context);
  const isAdmin = isAdminRole(user.role);

  const [team, sessions, activity, keyStatuses] = await Promise.all([
    isAdmin ? listTeam(env) : null,
    listSessions(env, user, request),
    isAdmin ? withSql(env, (sql) => listAudit(sql, 100)) : null,
    isAdmin ? listWorkspaceKeys(env).catch(() => null) : null,
  ]);

  const connections = keyStatuses ? connectionOverview(keyStatuses, connectionStatuses(env)) : null;

  return { user, team, sessions, activity, connections, minPasswordLength: MIN_PASSWORD_LENGTH };
}

type ActionResult = {
  error?: string;
  notice?: string;
  inviteLink?: string;
  inviteEmail?: string;

  /** The invite is on its way by email too (the link is still shown to copy). */
  inviteEmailed?: boolean;
  resetLink?: string;
  resetEmail?: string;
};

export async function action({ request, context }: ActionFunctionArgs): Promise<ActionResult> {
  const env = getTeamEnv(context);
  const user = requireUser(context);
  const form = await request.formData();
  const intent = form.get('intent');
  const meta = requestMeta(request);
  const mail = mailContext(context);
  const baseUrl = emailBaseUrl(env as Record<string, unknown>, request);

  if (intent === 'change-password') {
    const error = await changeOwnPassword(
      env,
      user,
      form.get('currentPassword'),
      form.get('newPassword'),
      request,
      meta,
    );

    if (error) {
      return { error };
    }

    await sendPasswordChanged(mail, user, baseUrl);

    return { notice: 'Password changed. Your other sessions were signed out.' };
  }

  if (intent === 'revoke-session') {
    const error = await revokeSession(env, user, form.get('sessionId'), meta);
    return error ? { error } : { notice: 'Session signed out.' };
  }

  if (intent === 'revoke-other-sessions') {
    const count = await revokeOtherSessions(env, user, request, meta);
    return { notice: count === 1 ? 'Signed out 1 other session.' : `Signed out ${count} other sessions.` };
  }

  if (!isAdminRole(user.role)) {
    return { error: 'Only admins can manage the team.' };
  }

  switch (intent) {
    case 'invite': {
      const result = await createInvite(env, user, form.get('email'), form.get('role'), meta);

      if (!result.ok) {
        return { error: result.error };
      }

      const inviteEmail = String(form.get('email') ?? '')
        .trim()
        .toLowerCase();
      const sent = await sendTeamInvite(mail, {
        email: inviteEmail,
        role: form.get('role') === 'admin' ? 'admin' : 'member',
        inviterName: user.name,
        link: `${baseUrl}/invite/${result.token}`,
        token: result.token,
        expiresDays: 7,
      });

      return {
        inviteLink: `${publicOrigin(request)}/invite/${result.token}`,
        inviteEmail,
        inviteEmailed: sent.status === 'queued' || sent.status === 'sent' || sent.status === 'retry',
      };
    }
    case 'reset-password': {
      const result = await createPasswordReset(env, user, form.get('memberId'), meta);

      if (!result.ok) {
        return { error: result.error };
      }

      return { resetLink: `${publicOrigin(request)}/reset/${result.token}`, resetEmail: result.email };
    }
    case 'revoke-invite': {
      await revokeInvite(env, user, form.get('email'), meta);
      return { notice: 'Invite cancelled.' };
    }
    case 'disable':
    case 'enable': {
      let changed: MemberChange | null = null;

      const error = await updateMember(
        env,
        user,
        form.get('memberId'),
        { disabled: intent === 'disable' },
        meta,
        (change) => (changed = change),
      );

      if (error) {
        return { error };
      }

      if (changed) {
        await sendMemberChange(mail, changed, baseUrl);
      }

      return { notice: intent === 'disable' ? 'Access removed.' : 'Access restored.' };
    }
    case 'make-admin':
    case 'make-member': {
      let changed: MemberChange | null = null;

      const error = await updateMember(
        env,
        user,
        form.get('memberId'),
        { role: intent === 'make-admin' ? 'admin' : 'member' },
        meta,
        (change) => (changed = change),
      );

      if (error) {
        return { error };
      }

      if (changed) {
        await sendMemberChange(mail, changed, baseUrl);
      }

      return { notice: 'Role updated.' };
    }
    case 'transfer-owner': {
      const error = await transferOwnership(env, user, form.get('memberId'), form.get('password'), meta);
      return error ? { error } : { notice: 'Ownership handed over. You are now an admin.' };
    }
    case 'signout-member': {
      const error = await signOutMember(env, user, form.get('memberId'), meta);
      return error ? { error } : { notice: 'Signed out on every device.' };
    }
    default:
      return { error: 'Unknown action.' };
  }
}

function timeAgo(value: string) {
  const seconds = Math.max(0, (Date.now() - new Date(value).getTime()) / 1000);

  if (seconds < 90) {
    return 'just now';
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${minutes} min ago`;
  }

  const hours = Math.round(minutes / 60);

  return hours < 24 ? `${hours} h ago` : formatDate(value);
}

const ALERT_ACTIONS = new Set<AuditAction>(['login.failure', 'login.throttled', 'member.disable', 'project.delete']);

function formatDate(value: string | null | undefined) {
  if (!value) {
    return 'Never';
  }

  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/*
 * Handing over the organization: a second step asks for the owner's password, so a
 * stray click can't give it away. The previous owner stays on as an admin.
 */
function MakeOwnerButton({ memberId, name, busy }: { memberId: string; name: string; busy: boolean }) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => setOpen(true)}>
        Make owner
      </button>
    );
  }

  return (
    <Form
      method="post"
      className="flex w-full flex-col gap-2 rounded-xl border border-devr-elements-borderColor p-3"
      onSubmit={() => setOpen(false)}
    >
      <input type="hidden" name="memberId" value={memberId} />
      <p className="text-[13px] text-devr-elements-textSecondary">
        {name} becomes the owner and decides how AI is paid for. You stay on as an admin. Enter your password to
        confirm.
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          required
          aria-label="Your password"
          placeholder="Your password"
          className={classNames(inputClass, 'max-w-xs')}
        />
        <button type="submit" name="intent" value="transfer-owner" className={primaryButtonClass} disabled={busy}>
          Hand over ownership
        </button>
        <button type="button" className={secondaryButtonClass} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </Form>
  );
}

function InviteLinkBox({
  link,
  email,
  kind = 'invite',
  emailed = false,
}: {
  link: string;
  email?: string;
  kind?: 'invite' | 'reset';
  emailed?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="mb-4 rounded-lg border border-accent-500/40 bg-accent-500/5 p-3">
      <p className="text-sm text-devr-elements-textPrimary">
        {emailed ? (
          <>
            We’re emailing the invite to <strong>{email}</strong>. You can also copy the link and send it yourself; it
            works once and expires in 7 days.
          </>
        ) : (
          <>
            {kind === 'reset' ? 'Password reset link' : 'Invite link'} for <strong>{email}</strong>. Send it to them; it
            works once and expires in {kind === 'reset' ? '24 hours' : '7 days'}.
          </>
        )}
      </p>
      <div className="mt-2 flex gap-2">
        <input readOnly value={link} className={inputClass} onFocus={(event) => event.currentTarget.select()} />
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => {
            void navigator.clipboard.writeText(link).then(() => setCopied(true));
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

function Section({
  title,
  description,
  children,
  id,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  id?: string;
}) {
  return (
    <section id={id} className="studio-card scroll-mt-6 p-5 sm:p-6">
      <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">{title}</h2>
      {description ? <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">{description}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

const pillLink =
  'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 text-[13px] font-medium text-devr-elements-textSecondary transition-colors hover:bg-devr-elements-background-depth-3 hover:text-devr-elements-textPrimary';

export default function TeamRoute() {
  const { user, team, sessions, activity, connections, minPasswordLength } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';
  const [searchParams] = useSearchParams();
  const focusInvite = searchParams.get('invite') === '1';
  const activeMembers = team ? team.members.filter((member) => !member.disabled).length : 0;

  return (
    <main className="min-h-full w-full overflow-y-auto bg-devr-elements-background-depth-2">
      <div className="sy-page mx-auto max-w-4xl space-y-5 px-4 py-8 sm:space-y-6 sm:px-6 sm:py-10">
        <header>
          <h1 className="text-[34px] font-bold tracking-[-0.03em] text-devr-elements-textPrimary">Team</h1>
          <p className="mt-1 text-[15px] text-devr-elements-textSecondary">
            {team
              ? `${activeMembers} ${activeMembers === 1 ? 'person' : 'people'} with access · you are ${isOwnerRole(user.role) ? 'the owner' : isAdminRole(user.role) ? 'an admin' : 'a member'}`
              : `Signed in as ${user.name} · ${roleLabel(user.role)}`}
          </p>
          <nav
            aria-label="Team shortcuts"
            className="-mx-1 mt-4 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]"
          >
            {isAdminRole(user.role) ? (
              <>
                <Link to="/settings/hosting" className={pillLink}>
                  <span aria-hidden="true" className="i-ph:rocket-launch" /> Where your apps go
                </Link>
                <Link to="/workspace-keys" className={pillLink}>
                  <span aria-hidden="true" className="i-ph:key" /> Workspace keys
                </Link>
              </>
            ) : null}
            <Link to="/" className={pillLink} reloadDocument>
              <span aria-hidden="true" className="i-ph:folders" /> Back to projects
            </Link>
            <Form method="post" action="/logout" reloadDocument>
              <button type="submit" className={pillLink}>
                <span aria-hidden="true" className="i-ph:sign-out" /> Sign out
              </button>
            </Form>
          </nav>
        </header>

        <FormError message={result?.error} />
        <FormNotice message={result?.notice} />
        {result?.resetLink ? <InviteLinkBox link={result.resetLink} email={result.resetEmail} kind="reset" /> : null}

        {connections ? (
          <Section
            id="connections"
            title="Connections"
            description="The AI, hosting and tools your workspace is connected to. Pick one to connect or manage it."
          >
            <ConnectionsOverview tiles={connections} />
          </Section>
        ) : null}

        {team ? (
          <>
            <Section
              id="invite"
              title="Invite someone"
              description="They get a link to set a password and join. Links work once and expire in 7 days."
            >
              {result?.inviteLink ? (
                <InviteLinkBox link={result.inviteLink} email={result.inviteEmail} emailed={result.inviteEmailed} />
              ) : null}
              <Form method="post" className="flex flex-wrap gap-2 items-end">
                <input type="hidden" name="intent" value="invite" />
                <label className="flex-1 min-w-56">
                  <span className="block text-sm text-devr-elements-textSecondary mb-1">Email</span>
                  <input
                    id="invite-email"
                    name="email"
                    type="email"
                    required
                    autoFocus={focusInvite}
                    placeholder="name@company.com"
                    className={inputClass}
                  />
                </label>
                <label>
                  <span className="block text-sm text-devr-elements-textSecondary mb-1">Role</span>
                  <select name="role" className={inputClass} defaultValue="member">
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                  </select>
                </label>
                <button type="submit" className={primaryButtonClass} disabled={busy}>
                  Create invite link
                </button>
              </Form>
              <p className="mt-3 text-xs text-devr-elements-textTertiary">
                Members can create, open and edit every team project. Only a project's owner or an admin can delete it.
                Admins can also invite people and remove access.
              </p>
            </Section>

            <Section title={`Members (${activeMembers} active)`}>
              <ul className="-mx-1 divide-y divide-devr-elements-borderColor">
                {team.members.map((member, index) => (
                  <li
                    key={member.id}
                    style={{ ['--sy-i' as string]: index }}
                    className="sy-enter flex flex-col gap-3 px-1 py-3 sm:flex-row sm:items-center"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <PersonAvatar
                        name={member.name}
                        photoUrl={null}
                        className={classNames('h-9 w-9 shrink-0 text-[12px]', member.disabled ? 'opacity-50' : '')}
                      />
                      <div className="min-w-0">
                        <div
                          className={classNames(
                            'truncate text-[14px] font-medium',
                            member.disabled
                              ? 'text-devr-elements-textTertiary line-through'
                              : 'text-devr-elements-textPrimary',
                          )}
                        >
                          {member.name}
                          {member.id === user.id ? (
                            <span className="ml-1.5 text-[12px] font-normal text-devr-elements-textTertiary">
                              (you)
                            </span>
                          ) : null}
                        </div>
                        <div className="truncate text-[12.5px] text-devr-elements-textTertiary">
                          {member.email} ·{' '}
                          {member.last_login_at ? `signed in ${timeAgo(member.last_login_at)}` : 'never signed in'}
                        </div>
                      </div>
                      <span
                        className={classNames(
                          'ml-auto shrink-0 rounded-full px-2 py-0.5 text-[11.5px] font-medium',
                          member.disabled
                            ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                            : isAdminRole(member.role)
                              ? 'bg-accent-500 text-onaccent'
                              : 'bg-devr-elements-background-depth-3 text-devr-elements-textSecondary',
                        )}
                      >
                        {member.disabled ? 'No access' : roleLabel(member.role)}
                      </span>
                    </div>
                    {member.id === user.id || isOwnerRole(member.role) ? null : (
                      <div className="pl-12 sm:pl-0">
                        <Form method="post" className="flex flex-wrap gap-2">
                          <input type="hidden" name="memberId" value={member.id} />
                          {!member.disabled ? (
                            <button
                              type="submit"
                              name="intent"
                              value="reset-password"
                              className={secondaryButtonClass}
                              disabled={busy}
                            >
                              Reset password
                            </button>
                          ) : null}
                          {!member.disabled ? (
                            <button
                              type="submit"
                              name="intent"
                              value="signout-member"
                              className={secondaryButtonClass}
                              disabled={busy}
                              title="Sign them out on every device. They keep access and can sign in again."
                            >
                              Sign out
                            </button>
                          ) : null}
                          {!member.disabled ? (
                            <button
                              type="submit"
                              name="intent"
                              value={member.role === 'admin' ? 'make-member' : 'make-admin'}
                              className={secondaryButtonClass}
                              disabled={busy}
                            >
                              {member.role === 'admin' ? 'Make member' : 'Make admin'}
                            </button>
                          ) : null}
                          {!member.disabled && isOwnerRole(user.role) ? (
                            <MakeOwnerButton memberId={member.id} name={member.name} busy={busy} />
                          ) : null}
                          <button
                            type="submit"
                            name="intent"
                            value={member.disabled ? 'enable' : 'disable'}
                            className={secondaryButtonClass}
                            disabled={busy}
                          >
                            {member.disabled ? 'Restore access' : 'Remove access'}
                          </button>
                        </Form>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Section>

            {team.invites.length > 0 ? (
              <Section title="Pending invites">
                <ul className="space-y-2">
                  {team.invites.map((invite) => (
                    <li key={invite.email} className="flex items-center justify-between text-sm">
                      <span className="text-devr-elements-textPrimary">
                        {invite.email}{' '}
                        <span className="text-devr-elements-textTertiary">
                          · {invite.role} · expires {formatDate(invite.expires_at)}
                        </span>
                      </span>
                      <Form method="post">
                        <input type="hidden" name="intent" value="revoke-invite" />
                        <input type="hidden" name="email" value={invite.email} />
                        <button type="submit" className={secondaryButtonClass} disabled={busy}>
                          Cancel
                        </button>
                      </Form>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
          </>
        ) : null}

        <Section title="Where you're signed in">
          <ul className="divide-y divide-devr-elements-borderColor">
            {sessions.map((session) => (
              <li key={session.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="i-ph:desktop text-xl text-devr-elements-textTertiary shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[14px] text-devr-elements-textPrimary">
                      {session.device}
                      {session.current ? (
                        <span className="ml-2 rounded-full bg-green-500/10 px-2 py-0.5 text-[11px] font-medium text-green-700 dark:text-green-400">
                          This browser
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[12px] text-devr-elements-textTertiary">
                      {session.ip ?? 'Unknown IP'} · active {timeAgo(session.last_seen_at)} · signed in{' '}
                      {formatDate(session.created_at)}
                    </div>
                  </div>
                </div>
                {session.current ? null : (
                  <Form method="post">
                    <input type="hidden" name="intent" value="revoke-session" />
                    <input type="hidden" name="sessionId" value={session.id} />
                    <button type="submit" className={secondaryButtonClass} disabled={busy}>
                      Sign out
                    </button>
                  </Form>
                )}
              </li>
            ))}
          </ul>
          {sessions.length > 1 ? (
            <Form method="post" className="mt-3">
              <input type="hidden" name="intent" value="revoke-other-sessions" />
              <button type="submit" className={secondaryButtonClass} disabled={busy}>
                Sign out all other sessions
              </button>
            </Form>
          ) : null}
        </Section>

        {activity ? (
          <Section title="Security activity">
            {activity.length === 0 ? (
              <p className="text-[13px] text-devr-elements-textTertiary">Nothing recorded yet.</p>
            ) : (
              <div className="max-h-[420px] overflow-y-auto -mx-2">
                <table className="w-full text-[13px]">
                  <tbody>
                    {activity.map((entry) => (
                      <tr key={entry.id} className="border-t border-devr-elements-borderColor first:border-t-0">
                        <td className="py-2 px-2 whitespace-nowrap text-devr-elements-textTertiary">
                          {formatDate(entry.at)}
                        </td>
                        <td className="py-2 px-2 text-devr-elements-textPrimary">
                          {entry.actor_name ?? entry.actor_email ?? 'Someone'}
                        </td>
                        <td
                          className={
                            'py-2 px-2 ' +
                            (ALERT_ACTIONS.has(entry.action)
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-devr-elements-textSecondary')
                          }
                        >
                          {AUDIT_LABELS[entry.action] ?? entry.action}
                          {entry.target ? (
                            <span className="text-devr-elements-textTertiary"> · {entry.target}</span>
                          ) : null}
                        </td>
                        <td className="py-2 px-2 text-right whitespace-nowrap text-devr-elements-textTertiary">
                          {entry.ip ?? ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        ) : null}

        <Section title="Change your password">
          <Form method="post" className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] items-end">
            <input type="hidden" name="intent" value="change-password" />
            <label>
              <span className="block text-sm text-devr-elements-textSecondary mb-1">Current password</span>
              <input
                name="currentPassword"
                type="password"
                required
                autoComplete="current-password"
                className={inputClass}
              />
            </label>
            <label>
              <span className="block text-sm text-devr-elements-textSecondary mb-1">
                New password ({minPasswordLength}+ characters)
              </span>
              <input
                name="newPassword"
                type="password"
                required
                minLength={minPasswordLength}
                autoComplete="new-password"
                className={inputClass}
              />
            </label>
            <button type="submit" className={primaryButtonClass} disabled={busy}>
              Update
            </button>
          </Form>
        </Section>
      </div>
    </main>
  );
}
