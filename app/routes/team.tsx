import { useCallback, useEffect, useRef, useState } from 'react';
import { redirect, useFetcher, useLoaderData, useLocation, useNavigate, useSearchParams } from 'react-router';
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router';
import { toast as notify } from 'react-toastify';
import { primaryButton } from '~/components/settings/ui';
import { ConnectionsOverview } from '~/components/team/ConnectionsOverview';
import { CopyLink, DIALOG_PANEL, InviteDialog, InviteSent } from '~/components/team/InviteDialog';
import { MembersPanel } from '~/components/team/MembersPanel';
import { OrganizationPanel } from '~/components/team/OrganizationPanel';
import { SecurityActivity } from '~/components/team/SecurityActivity';
import { Dialog, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { tabPanelProps, Tabs, type TabItem } from '~/components/ui/Tabs';
import { emailBaseUrl, mailContext } from '~/lib/.server/email';
import { sendMemberChange, sendTeamInvite } from '~/lib/.server/email/account-mail';
import { connectionStatuses } from '~/lib/.server/hosting/service';
import {
  createInvite,
  createPasswordReset,
  listTeam,
  readSessionToken,
  revokeInvite,
  signOutMember,
  transferOwnership,
  updateMember,
  type MemberChange,
  type TeamUser,
} from '~/lib/.server/team/auth';
import { handoverConfirmation } from '~/lib/.server/team/oauth-signin';
import { currentOrganization, renameOrganization } from '~/lib/.server/team/organizations';
import { listAudit, requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { listWorkspaceKeys } from '~/lib/.server/team/workspace-keys';
import { pageTitle } from '~/lib/brand';
import { editionName } from '~/lib/edition';
import { connectionOverview } from '~/lib/team/connections-overview';
import { isAdminRole, isOwnerRole } from '~/lib/team/roles';
import { teamTab, teamTabs, teamTabSearch, type TeamTab } from '~/lib/team/team-page';

export const meta: MetaFunction = () => [{ title: pageTitle('Team') }];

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

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);

  if (!isTeamModeConfigured(env)) {
    return redirect('/');
  }

  const user = requireUser(context);

  // Members manage their password and devices in Settings → Account; the rest of this page is for admins.
  if (!isAdminRole(user.role)) {
    throw redirect('/settings/account');
  }

  // Devr Cloud runs AI, hosting and email for everyone: no connections to manage, so no such tab.
  const platformRuns = editionName(env) === 'cloud';
  const asked = new URL(request.url).searchParams.get('tab');

  if (asked && teamTab(asked, platformRuns) !== asked.trim().toLowerCase()) {
    const url = new URL(request.url);
    throw redirect(`${url.pathname}${teamTabSearch(url.searchParams, teamTab(asked, platformRuns))}`);
  }

  const [team, activity, keyStatuses, organization, confirmation] = await Promise.all([
    listTeam(env),
    withSql(env, (sql) => listAudit(sql, ACTIVITY_LIMIT)),
    platformRuns ? null : listWorkspaceKeys(env).catch(() => null),
    currentOrganization(env).catch(() => null),
    isOwnerRole(user.role) ? handoverConfirmation(env, user, readSessionToken(request)) : null,
  ]);

  const connections = keyStatuses ? connectionOverview(keyStatuses, connectionStatuses(env)) : null;

  return {
    user: { id: user.id, name: user.name, role: user.role },
    team,
    activity,
    connections,
    orgName: organization?.name ?? null,
    confirmation,
    platformRuns,
  };
}

/** How much of the security log the Activity tab loads; it pages through it on the page. */
const ACTIVITY_LIMIT = 300;

export type ActionResult = {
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

  if (!isAdminRole(user.role)) {
    return { error: 'Only admins can manage the team.' };
  }

  switch (intent) {
    // The organization's name (the owner only; Devr Cloud names it after them at signup).
    case 'rename-team': {
      const error = await renameOrganization(env, user, form.get('name'), meta);
      return error ? { error } : { notice: 'Team name saved.' };
    }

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
      const error = await transferOwnership(
        env,
        user,
        form.get('memberId'),
        { password: form.get('password'), sessionToken: readSessionToken(request) },
        meta,
      );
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

/* --------------------------------------------------------------------- page */

/* .tsx so UnoCSS sees these icon names. */
const TAB_LABELS: Record<TeamTab, { label: string; icon: string }> = {
  members: { label: 'Members', icon: 'i-ph:users-three' },
  connections: { label: 'Connections', icon: 'i-ph:plugs-connected' },
  activity: { label: 'Activity', icon: 'i-ph:clock-counter-clockwise' },
  organization: { label: 'Organization', icon: 'i-ph:buildings' },
};

/** A link someone has to pass on by hand: a new invite link from "Send a new link", or a password reset link. */
type SharedLink =
  { kind: 'invite'; result: ActionResult & { inviteLink: string } } | { kind: 'reset'; link: string; email?: string };

function LinkDialog({
  shared,
  manyTeams,
  onClose,
}: {
  shared: SharedLink | null;
  manyTeams: boolean;
  onClose: () => void;
}) {
  return (
    <DialogRoot open={shared !== null} onOpenChange={(open) => (open ? null : onClose())}>
      {shared ? (
        <Dialog onClose={onClose} className={DIALOG_PANEL}>
          <DialogTitle className="pr-8 text-[19px] font-semibold tracking-[-0.02em]">
            {shared.kind === 'invite' ? 'New invite link' : 'Password reset link'}
          </DialogTitle>
          <DialogDescription className="text-[13.5px]">
            {shared.kind === 'invite'
              ? 'The old link no longer works.'
              : `Send it to ${shared.email ?? 'them'} yourself. It works once and expires in 24 hours.`}
          </DialogDescription>
          <div className="mt-5">
            {shared.kind === 'invite' ? (
              <InviteSent result={shared.result} manyTeams={manyTeams} />
            ) : (
              <CopyLink link={shared.link} label="Password reset link" />
            )}
          </div>
          <div className="mt-5 flex justify-end">
            <button type="button" className={primaryButton} onClick={onClose}>
              Done
            </button>
          </div>
        </Dialog>
      ) : null}
    </DialogRoot>
  );
}

export default function TeamRoute() {
  const { user, team, activity, connections, orgName, platformRuns, confirmation } = useLoaderData<typeof loader>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const tab = teamTab(searchParams.get('tab'), platformRuns);
  const [inviteOpen, setInviteOpen] = useState(searchParams.get('invite') === '1');
  const [transferTo, setTransferTo] = useState(searchParams.get('owner') ?? '');
  const [shared, setShared] = useState<SharedLink | null>(null);
  const fetcher = useFetcher<ActionResult>({ key: 'team-action' });
  const handled = useRef<ActionResult | undefined>(undefined);
  const busy = fetcher.state !== 'idle';

  // Each tab is its own history entry, so Back returns to the previous tab.
  const selectTab = useCallback(
    (next: TeamTab) => {
      if (next !== tab) {
        navigate(
          { pathname: location.pathname, search: teamTabSearch(location.search, next) },
          { preventScrollReset: true },
        );
      }
    },
    [tab, navigate, location.pathname, location.search],
  );

  const act = useCallback(
    (fields: Record<string, string>) => fetcher.submit(fields, { method: 'post', action: '/team' }),
    [fetcher],
  );

  // One toast (or link dialog) per answer from the server.
  useEffect(() => {
    const data = fetcher.data;

    if (fetcher.state !== 'idle' || !data || handled.current === data) {
      return;
    }

    handled.current = data;

    if (data.error) {
      notify.error(data.error);
    } else if (data.resetLink) {
      setShared({ kind: 'reset', link: data.resetLink, email: data.resetEmail });
    } else if (data.inviteLink) {
      setShared({ kind: 'invite', result: { ...data, inviteLink: data.inviteLink } });
      notify.success(`New invite link for ${data.inviteEmail}`);
    } else if (data.notice) {
      notify.success(data.notice);
    }
  }, [fetcher.state, fetcher.data]);

  const active = team.members.filter((member) => !member.disabled).length;

  const tabs: TabItem<TeamTab>[] = teamTabs(platformRuns).map((id) => ({
    id,
    ...TAB_LABELS[id],
    ...(id === 'members' ? { count: team.members.length } : {}),
  }));

  return (
    <main className="min-h-full w-full overflow-y-auto bg-devr-elements-background-depth-2">
      <div className="sy-page mx-auto max-w-[960px] px-4 pb-16 pt-8 sm:px-6 sm:pt-10">
        <header>
          <h1 className="text-[30px] font-bold tracking-[-0.03em] text-devr-elements-textPrimary sm:text-[34px]">
            {orgName ?? 'Team'}
          </h1>
          <p className="mt-1 text-[15px] text-devr-elements-textSecondary">
            {active} {active === 1 ? 'person' : 'people'} with access · you are{' '}
            {isOwnerRole(user.role) ? 'the owner' : 'an admin'}
          </p>
        </header>

        <Tabs items={tabs} selected={tab} onSelect={selectTab} label="Team" idPrefix="team" className="mt-6 w-fit" />

        <div {...tabPanelProps('team', tab)} className="mt-6 outline-none">
          {tab === 'members' ? (
            <MembersPanel
              viewer={user}
              members={team.members}
              invites={team.invites}
              act={act}
              busy={busy}
              onInvite={() => setInviteOpen(true)}
              onMakeOwner={(memberId) => {
                setTransferTo(memberId);
                selectTab('organization');
              }}
            />
          ) : null}

          {tab === 'connections' && !platformRuns ? (
            <div>
              <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">
                Connections
              </h2>
              <p className="mb-4 mt-0.5 text-[13px] text-devr-elements-textSecondary">
                The AI, hosting and tools your workspace is connected to. Pick one to connect or manage it.
              </p>
              {connections ? (
                <ConnectionsOverview tiles={connections} />
              ) : (
                <p
                  role="alert"
                  className="rounded-[14px] bg-red-500/10 px-4 py-3 text-[13px] text-red-600 dark:text-red-400"
                >
                  The workspace’s connections could not be read. Reload the page to try again.
                </p>
              )}
            </div>
          ) : null}

          {tab === 'activity' ? <SecurityActivity entries={activity} /> : null}

          {tab === 'organization' ? (
            <OrganizationPanel
              platformRuns={platformRuns}
              viewer={user}
              orgName={orgName}
              members={team.members}
              invites={team.invites}
              act={act}
              busy={busy}
              transferTo={transferTo}
              onTransferTo={setTransferTo}
              confirmation={confirmation}
            />
          ) : null}
        </div>
      </div>

      <InviteDialog open={inviteOpen} onClose={() => setInviteOpen(false)} manyTeams={platformRuns} />
      <LinkDialog shared={shared} manyTeams={platformRuns} onClose={() => setShared(null)} />
    </main>
  );
}
