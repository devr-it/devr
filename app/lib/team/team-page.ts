import { cloudExtension } from '@devr/cloud/extension';
import type { AuditAction } from './audit';
import { accountTakeoverRefusal } from './roles';

/*
 * The Team page's tabs, member list filters and activity log grouping. Pure, so
 * the page and its specs share them.
 */

export const TEAM_TABS = ['members', 'connections', 'activity', 'organization'] as const;

export type TeamTab = (typeof TEAM_TABS)[number];

export const DEFAULT_TEAM_TAB: TeamTab = 'members';

/**
 * The tabs a server shows. Where the platform runs AI, hosting and email for everyone (Devr
 * Cloud), there are no connections to manage, so that tab is not there.
 */
export function teamTabs(platformRuns: boolean): readonly TeamTab[] {
  return platformRuns ? TEAM_TABS.filter((tab) => tab !== 'connections') : TEAM_TABS;
}

/** The tab a `?tab=` value asks for; anything unknown, missing or not shown here is Members. */
export function teamTab(value: string | null | undefined, platformRuns = false): TeamTab {
  const normalized = (value ?? '').trim().toLowerCase();
  return (teamTabs(platformRuns) as readonly string[]).includes(normalized)
    ? (normalized as TeamTab)
    : DEFAULT_TEAM_TAB;
}

/**
 * The search string after choosing a tab: other parameters stay, the default tab
 * keeps the address short (`/team`), and one-off flags such as `invite=1` and `owner=…` drop off.
 */
export function teamTabSearch(current: URLSearchParams | string, next: TeamTab): string {
  const params = new URLSearchParams(current);

  params.delete('invite');
  params.delete('owner');

  if (next === DEFAULT_TEAM_TAB) {
    params.delete('tab');
  } else {
    params.set('tab', next);
  }

  const text = params.toString();

  return text ? `?${text}` : '';
}

/* ---------------------------------------------------------------- members */

export type MemberStatus = 'active' | 'disabled' | 'invited';

export type RoleFilter = 'all' | 'owner' | 'admin' | 'member';

export type StatusFilter = 'all' | MemberStatus;

export interface MemberLike {
  name: string;
  email: string;
  role: string;
  disabled: boolean;
}

export interface InviteLike {
  email: string;
  role: string;
}

export interface MemberFilter {
  query: string;
  role: RoleFilter;
  status: StatusFilter;
}

export const EMPTY_MEMBER_FILTER: MemberFilter = { query: '', role: 'all', status: 'all' };

function matchesQuery(query: string, ...fields: string[]) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = fields.join(' ').toLowerCase();

  return words.every((word) => haystack.includes(word));
}

/** Members matching the search box and the role and status choices. */
export function filterMembers<T extends MemberLike>(members: T[], filter: MemberFilter): T[] {
  return members.filter(
    (member) =>
      (filter.role === 'all' || member.role === filter.role) &&
      (filter.status === 'all' || filter.status === (member.disabled ? 'disabled' : 'active')) &&
      matchesQuery(filter.query, member.name, member.email),
  );
}

/** Pending invites matching the same choices (an invite's status is always "invited"; nobody is invited as owner). */
export function filterInvites<T extends InviteLike>(invites: T[], filter: MemberFilter): T[] {
  return invites.filter(
    (invite) =>
      (filter.role === 'all' || invite.role === filter.role) &&
      (filter.status === 'all' || filter.status === 'invited') &&
      matchesQuery(filter.query, invite.email),
  );
}

export function isFiltered(filter: MemberFilter): boolean {
  return filter.query.trim() !== '' || filter.role !== 'all' || filter.status !== 'all';
}

/*
 * What an admin may do to someone on the list, mirroring the server's rules
 * (updateMember, transferOwnership): nobody changes themselves or the owner here,
 * a disabled person can only be given access back, and only the owner hands over
 * ownership.
 */
export interface MemberPermissions {
  manage: boolean;
  changeRole: boolean;
  resetPassword: boolean;
  signOut: boolean;
  makeOwner: boolean;
  removeAccess: boolean;
  restoreAccess: boolean;
}

export function memberPermissions(
  viewer: { id: string; role: string },
  member: { id: string; role: string; disabled: boolean },
): MemberPermissions {
  const viewerIsAdmin = viewer.role === 'owner' || viewer.role === 'admin';
  const outranks = viewer.role === 'owner' || member.role !== 'admin';
  const manage = viewerIsAdmin && outranks && member.id !== viewer.id && member.role !== 'owner';
  const active = manage && !member.disabled;

  return {
    manage,
    changeRole: active,

    // Reset links and signing out hand over the account: only the owner does them to an admin.
    resetPassword: active && accountTakeoverRefusal(viewer, member) === null,
    signOut: active && accountTakeoverRefusal(viewer, member) === null,
    makeOwner: active && viewer.role === 'owner',
    removeAccess: active,
    restoreAccess: manage && member.disabled,
  };
}

/* --------------------------------------------------------------- activity */

const CORE_KINDS = ['sign-in', 'people', 'projects', 'apps', 'workspace'] as const;

/** A group of audit actions; the Cloud code adds its own, named after the actions' area (`<area>.<what>`). */
export type ActivityKind = (typeof CORE_KINDS)[number] | (typeof cloudExtension.activityKinds)[number]['id'];

export const ACTIVITY_KINDS: readonly ActivityKind[] = [
  ...CORE_KINDS,
  ...cloudExtension.activityKinds.map((kind) => kind.id),
];

export const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
  'sign-in': 'Sign-in and security',
  people: 'People and access',
  projects: 'Projects',
  apps: 'Apps',
  workspace: 'Workspace settings',
  ...(Object.fromEntries(cloudExtension.activityKinds.map((kind) => [kind.id, kind.label])) as Record<
    (typeof cloudExtension.activityKinds)[number]['id'],
    string
  >),
};

const CLOUD_KINDS: ReadonlySet<string> = new Set(cloudExtension.activityKinds.map((kind) => kind.id));

/** The group an audit action belongs to, for the Activity tab's type filter and icons. */
export function activityKind(action: string): ActivityKind {
  const [area] = action.split('.');

  switch (area) {
    case 'login':
    case 'logout':
    case 'identity':
    case 'reset':
    case 'password':
    case 'session':
      return 'sign-in';
    case 'invite':
    case 'member':
    case 'owner':
    case 'setup':
      return 'people';
    case 'project':
    case 'library':
      return 'projects';
    case 'app':
    case 'infra':
      return 'apps';
    default:
      return CLOUD_KINDS.has(area) ? (area as ActivityKind) : 'workspace';
  }
}

/** Entries that deserve attention: failed or blocked sign-ins, removed access, deleted projects. */
export const ALERT_ACTIONS: ReadonlySet<AuditAction | string> = new Set<AuditAction>([
  'login.failure',
  'login.throttled',
  'member.disable',
  'project.delete',
]);

export interface ActivityLike {
  action: string;
  actor_email: string | null;
  actor_name: string | null;
}

export interface ActivityFilter {
  kind: 'all' | ActivityKind;

  /** An actor's email, or 'all'. */
  person: string;
}

export const EMPTY_ACTIVITY_FILTER: ActivityFilter = { kind: 'all', person: 'all' };

export function filterActivity<T extends ActivityLike>(entries: T[], filter: ActivityFilter): T[] {
  return entries.filter(
    (entry) =>
      (filter.kind === 'all' || activityKind(entry.action) === filter.kind) &&
      (filter.person === 'all' || entry.actor_email === filter.person),
  );
}

/** Everyone who appears in the log, by name, for the person filter. */
export function activityPeople(entries: ActivityLike[]): { email: string; name: string }[] {
  const people = new Map<string, string>();

  for (const entry of entries) {
    if (entry.actor_email && !people.has(entry.actor_email)) {
      people.set(entry.actor_email, entry.actor_name || entry.actor_email);
    }
  }

  return [...people].map(([email, name]) => ({ email, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** How many log entries one "Show more" adds. */
export const ACTIVITY_PAGE = 25;

/** "Today", "Yesterday" or the date, for the Activity tab's day headings (in the browser's time zone). */
export function dayHeading(value: string | number | Date, now: number): string {
  const day = new Date(value);
  const today = new Date(now);
  const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(day)) / 86_400_000);

  if (days === 0) {
    return 'Today';
  }

  if (days === 1) {
    return 'Yesterday';
  }

  return day.toLocaleDateString(undefined, {
    weekday: days < 7 ? 'long' : undefined,
    month: 'long',
    day: 'numeric',
    year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  });
}

/** Splits entries (newest first) into runs that share a heading, keeping their order. */
export function groupByHeading<T>(entries: T[], heading: (entry: T) => string): { heading: string; entries: T[] }[] {
  const groups: { heading: string; entries: T[] }[] = [];

  for (const entry of entries) {
    const label = heading(entry);
    const last = groups[groups.length - 1];

    if (last && last.heading === label) {
      last.entries.push(entry);
    } else {
      groups.push({ heading: label, entries: [entry] });
    }
  }

  return groups;
}

/** "expires in 6 days", "expires in 5 h", "expires soon" or "expired", for pending invites. */
export function expiresIn(value: string | number | Date, now: number): string {
  const hours = (new Date(value).getTime() - now) / 3_600_000;

  if (hours <= 0) {
    return 'expired';
  }

  if (hours < 1) {
    return 'expires soon';
  }

  if (hours < 36) {
    return `expires in ${Math.round(hours)} h`;
  }

  const days = Math.round(hours / 24);

  return `expires in ${days} days`;
}
