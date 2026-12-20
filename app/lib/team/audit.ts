import { cloudExtension } from '@devr/cloud/extension';

/* Audit actions and their labels; shared by the server and the Team page. The Cloud code adds its own. */

type CoreAuditAction =
  | 'login.success'
  | 'login.oauth'
  | 'login.failure'
  | 'login.throttled'
  | 'logout'
  | 'identity.link'
  | 'identity.unlink'
  | 'identity.takeover'
  | 'identity.confirm'
  | 'invite.create'
  | 'invite.revoke'
  | 'invite.accept'
  | 'reset.create'
  | 'reset.redeem'
  | 'reset.request'
  | 'member.disable'
  | 'team.rename'
  | 'signup'
  | 'email.verified'
  | 'member.enable'
  | 'member.role'
  | 'owner.transfer'
  | 'member.ai_limit'
  | 'member.signout'
  | 'password.change'
  | 'session.revoke'
  | 'session.revoke_others'
  | 'project.delete'
  | 'project.share'
  | 'project.secret'
  | 'app.publish'
  | 'app.promote'
  | 'app.rollback'
  | 'app.backend'
  | 'app.restore'
  | 'app.invite'
  | 'app.invite_revoke'
  | 'app.invite_accept'
  | 'infra.provision'
  | 'infra.change'
  | 'library.create'
  | 'library.update'
  | 'library.delete'
  | 'library.default'
  | 'setup.admin'
  | 'workspace.key'
  | 'member.ai_key'
  | 'workspace.ai_keys_policy'
  | 'workspace.connectors'
  | 'workspace.hosting'
  | 'workspace.budgets'
  | 'workspace.badge'
  | 'app.listing'
  | 'app.share'
  | 'app.unshare'
  | 'app.remix';

export type AuditAction = CoreAuditAction | keyof typeof cloudExtension.auditLabels;

const CORE_LABELS: Record<CoreAuditAction, string> = {
  'login.success': 'Signed in',
  'login.oauth': 'Signed in with Google or GitHub',
  'login.failure': 'Failed sign-in',
  'login.throttled': 'Sign-in blocked (too many attempts)',
  logout: 'Signed out',
  'identity.link': 'Connected a Google or GitHub sign-in',
  'identity.unlink': 'Disconnected a Google or GitHub sign-in',
  'identity.takeover': 'Took over an unconfirmed signup with a verified Google or GitHub sign-in',
  'identity.confirm': 'Confirmed it was them with Google or GitHub',
  'invite.create': 'Created invite',
  'invite.revoke': 'Cancelled invite',
  'invite.accept': 'Joined the team',
  'reset.create': 'Created password reset link',
  'reset.redeem': 'Reset password',
  'reset.request': 'Asked for a password reset link',
  'member.disable': 'Removed access',
  'team.rename': 'Renamed the team',
  signup: 'Signed up',
  'email.verified': 'Confirmed their email',
  'member.enable': 'Restored access',
  'member.role': 'Changed role',
  'owner.transfer': 'Handed over ownership',
  'member.ai_limit': 'Changed a person’s AI limit',
  'member.signout': 'Signed member out everywhere',
  'password.change': 'Changed password',
  'session.revoke': 'Signed out a session',
  'session.revoke_others': 'Signed out other sessions',
  'project.delete': 'Deleted project',
  'project.share': 'Changed project sharing',
  'project.secret': 'Changed a project secret',
  'app.publish': 'Published to Dev',
  'app.promote': 'Promoted to Prod',
  'app.rollback': 'Rolled back',
  'app.backend': 'Changed app users or data',
  'app.restore': 'Restored an app’s data from a backup',
  'app.invite': 'Invited someone to an app',
  'app.invite_revoke': 'Cancelled an app invite',
  'app.invite_accept': 'Joined an app from an invite',
  'infra.provision': 'Set up own hosting for an app',
  'infra.change': 'Changed an app’s hosting',
  'library.create': 'Added to library',
  'library.update': 'Edited library item',
  'library.delete': 'Removed library item',
  'library.default': 'Changed the recommended design system',
  'setup.admin': 'Set up the organization as its owner',
  'workspace.key': 'Changed a workspace key',
  'member.ai_key': 'Changed their own AI key',
  'workspace.ai_keys_policy': 'Changed who pays for AI',
  'workspace.connectors': 'Changed custom connectors',
  'workspace.hosting': 'Changed where apps go',
  'workspace.budgets': 'Changed AI spending limits',
  'workspace.badge': 'Changed the Made with Devr badge',
  'app.listing': 'Changed who can remix or find an app',
  'app.share': 'Shared a link to an app',
  'app.unshare': 'Stopped sharing an app link',
  'app.remix': 'Remixed an app',
};

export const AUDIT_LABELS: Record<AuditAction, string> = { ...CORE_LABELS, ...cloudExtension.auditLabels };
