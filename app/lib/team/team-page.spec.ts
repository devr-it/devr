import { describe, expect, it } from 'vitest';
import {
  activityKind,
  activityPeople,
  dayHeading,
  teamTabs,
  EMPTY_MEMBER_FILTER,
  expiresIn,
  filterActivity,
  filterInvites,
  filterMembers,
  groupByHeading,
  isFiltered,
  memberPermissions,
  teamTab,
  teamTabSearch,
} from './team-page';

describe('teamTab', () => {
  it('reads the tab from ?tab= and falls back to members', () => {
    expect(teamTab('activity')).toBe('activity');
    expect(teamTab('Organization ')).toBe('organization');
    expect(teamTab('connections')).toBe('connections');
    expect(teamTab(null)).toBe('members');
    expect(teamTab('')).toBe('members');
    expect(teamTab('passwords')).toBe('members');
  });
});

describe('teamTabSearch', () => {
  it('sets the tab and keeps other parameters', () => {
    expect(teamTabSearch('?x=1', 'activity')).toBe('?x=1&tab=activity');
    expect(teamTabSearch(new URLSearchParams('tab=activity'), 'organization')).toBe('?tab=organization');
  });

  it('keeps the address short for the default tab', () => {
    expect(teamTabSearch('?tab=activity', 'members')).toBe('');
    expect(teamTabSearch('?tab=activity&x=1', 'members')).toBe('?x=1');
  });

  it('drops the one-off invite flag', () => {
    expect(teamTabSearch('?invite=1', 'connections')).toBe('?tab=connections');
  });
});

const people = [
  { id: 'o', name: 'Olivia Owner', email: 'owner@example.com', role: 'owner', disabled: false },
  { id: 'a', name: 'Adam Admin', email: 'adam@example.com', role: 'admin', disabled: false },
  { id: 'm', name: 'Maya Member', email: 'maya@example.com', role: 'member', disabled: false },
  { id: 'd', name: 'Dan Disabled', email: 'dan@example.com', role: 'member', disabled: true },
];
const invites = [
  { email: 'nora@example.com', role: 'member' },
  { email: 'priya@example.com', role: 'admin' },
];

describe('member filters', () => {
  it('shows everyone with no filter', () => {
    expect(filterMembers(people, EMPTY_MEMBER_FILTER)).toHaveLength(4);
    expect(filterInvites(invites, EMPTY_MEMBER_FILTER)).toHaveLength(2);
    expect(isFiltered(EMPTY_MEMBER_FILTER)).toBe(false);
  });

  it('searches names and emails, every word', () => {
    const filter = { ...EMPTY_MEMBER_FILTER, query: 'maya EXAMPLE' };
    expect(filterMembers(people, filter).map((person) => person.id)).toEqual(['m']);
    expect(filterInvites(invites, { ...EMPTY_MEMBER_FILTER, query: 'priya' })).toHaveLength(1);
    expect(isFiltered(filter)).toBe(true);
  });

  it('filters by role', () => {
    const filter = { ...EMPTY_MEMBER_FILTER, role: 'admin' as const };
    expect(filterMembers(people, filter).map((person) => person.id)).toEqual(['a']);
    expect(filterInvites(invites, filter).map((invite) => invite.email)).toEqual(['priya@example.com']);
  });

  it('filters by status: invites only show as invited', () => {
    expect(filterMembers(people, { ...EMPTY_MEMBER_FILTER, status: 'disabled' }).map((p) => p.id)).toEqual(['d']);
    expect(filterMembers(people, { ...EMPTY_MEMBER_FILTER, status: 'active' })).toHaveLength(3);
    expect(filterMembers(people, { ...EMPTY_MEMBER_FILTER, status: 'invited' })).toHaveLength(0);
    expect(filterInvites(invites, { ...EMPTY_MEMBER_FILTER, status: 'invited' })).toHaveLength(2);
    expect(filterInvites(invites, { ...EMPTY_MEMBER_FILTER, status: 'active' })).toHaveLength(0);
  });
});

describe('memberPermissions', () => {
  const owner = { id: 'o', role: 'owner' };
  const admin = { id: 'a', role: 'admin' };

  it('lets nobody change themselves or the owner here', () => {
    expect(memberPermissions(owner, people[0]).manage).toBe(false);
    expect(memberPermissions(admin, people[0]).manage).toBe(false);
    expect(memberPermissions(admin, people[1]).manage).toBe(false);
  });

  it('only the owner manages an admin; admins manage members', () => {
    const otherAdmin = { id: 'a2', role: 'admin', disabled: false };
    const member = { id: 'm', role: 'member', disabled: false };
    const all = { manage: true, changeRole: true, resetPassword: true, signOut: true, removeAccess: true };
    expect(memberPermissions(owner, otherAdmin)).toMatchObject(all);
    expect(memberPermissions(admin, member)).toMatchObject(all);
    expect(Object.values(memberPermissions(admin, otherAdmin)).some(Boolean)).toBe(false);
  });

  it('only the owner can hand over ownership', () => {
    expect(memberPermissions(owner, people[2]).makeOwner).toBe(true);
    expect(memberPermissions(admin, people[2]).makeOwner).toBe(false);
    expect(memberPermissions(admin, people[2]).changeRole).toBe(true);
  });

  it('a disabled person can only get access back', () => {
    const can = memberPermissions(owner, people[3]);
    expect(can).toMatchObject({
      manage: true,
      restoreAccess: true,
      removeAccess: false,
      changeRole: false,
      resetPassword: false,
      signOut: false,
      makeOwner: false,
    });
  });

  it('members manage nobody', () => {
    expect(memberPermissions({ id: 'm', role: 'member' }, people[1]).manage).toBe(false);
  });
});

describe('activity', () => {
  const entries = [
    { action: 'login.failure', actor_email: 'maya@example.com', actor_name: 'Maya Member' },
    { action: 'invite.create', actor_email: 'owner@example.com', actor_name: 'Olivia Owner' },
    { action: 'app.publish', actor_email: 'maya@example.com', actor_name: 'Maya Member' },
    { action: 'workspace.key', actor_email: null, actor_name: null },
  ];

  it('groups actions by kind', () => {
    expect(activityKind('login.failure')).toBe('sign-in');
    expect(activityKind('password.change')).toBe('sign-in');
    expect(activityKind('owner.transfer')).toBe('people');
    expect(activityKind('project.delete')).toBe('projects');
    expect(activityKind('infra.change')).toBe('apps');
    expect(activityKind('workspace.hosting')).toBe('workspace');
    expect(activityKind('something.new')).toBe('workspace');
  });

  it('filters by kind and person', () => {
    expect(filterActivity(entries, { kind: 'sign-in', person: 'all' })).toHaveLength(1);
    expect(filterActivity(entries, { kind: 'all', person: 'maya@example.com' })).toHaveLength(2);
    expect(filterActivity(entries, { kind: 'apps', person: 'owner@example.com' })).toHaveLength(0);
  });

  it('lists the people in the log once, by name', () => {
    expect(activityPeople(entries)).toEqual([
      { email: 'maya@example.com', name: 'Maya Member' },
      { email: 'owner@example.com', name: 'Olivia Owner' },
    ]);
  });

  it('heads days as Today, Yesterday or the date', () => {
    const now = new Date(2026, 11, 16, 9, 0).getTime();
    expect(dayHeading(new Date(2026, 11, 16, 0, 5), now)).toBe('Today');
    expect(dayHeading(new Date(2026, 11, 15, 23, 59), now)).toBe('Yesterday');
    expect(dayHeading(new Date(2026, 10, 2), now)).not.toMatch(/Today|Yesterday/);
  });

  it('groups runs that share a heading, in order', () => {
    const groups = groupByHeading(['a1', 'a2', 'b1', 'a3'], (value) => value[0]);
    expect(groups.map((group) => [group.heading, group.entries.length])).toEqual([
      ['a', 2],
      ['b', 1],
      ['a', 1],
    ]);
  });
});

describe('expiresIn', () => {
  const now = Date.UTC(2026, 11, 16, 12);
  const hours = (count: number) => now + count * 3_600_000;

  it('says how long an invite has left', () => {
    expect(expiresIn(hours(7 * 24), now)).toBe('expires in 7 days');
    expect(expiresIn(hours(5), now)).toBe('expires in 5 h');
    expect(expiresIn(hours(0.5), now)).toBe('expires soon');
    expect(expiresIn(hours(-1), now)).toBe('expired');
  });
});

describe('the Team page’s tabs per edition', () => {
  it('has no Connections tab where the platform runs AI and hosting (Devr Cloud)', () => {
    expect(teamTabs(true)).toEqual(['members', 'activity', 'organization']);
    expect(teamTab('connections', true)).toBe('members');
    expect(teamTab('activity', true)).toBe('activity');
  });

  it('keeps every tab in Community', () => {
    expect(teamTabs(false)).toEqual(['members', 'connections', 'activity', 'organization']);
    expect(teamTab('connections')).toBe('connections');
  });
});
