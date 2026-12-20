import { cloudExtension } from '@devr/cloud/extension';
import { useEffect, useMemo, useState } from 'react';
import { useHydrated } from 'remix-utils/use-hydrated';
import { PillSelect } from './PillSelect';
import { quietButton, secondaryButton } from '~/components/settings/ui';
import { TimeAgo } from '~/components/ui/TimeAgo';
import { AUDIT_LABELS, type AuditAction } from '~/lib/team/audit';
import {
  ACTIVITY_KIND_LABELS,
  ACTIVITY_KINDS,
  ACTIVITY_PAGE,
  activityKind,
  activityPeople,
  ALERT_ACTIONS,
  dayHeading,
  EMPTY_ACTIVITY_FILTER,
  filterActivity,
  groupByHeading,
  type ActivityFilter,
  type ActivityKind,
} from '~/lib/team/team-page';
import { stableDate } from '~/lib/team/time-ago';
import { classNames } from '~/utils/classNames';

/*
 * Team → Activity: the security log (sign-ins, access changes, deletions and
 * workspace changes), newest first, by day, with type and person filters.
 */

export interface ActivityEntry {
  id: string;
  at: string;
  actor_email: string | null;
  actor_name: string | null;
  action: AuditAction;
  target: string | null;
  ip: string | null;
}

/* .tsx so UnoCSS sees these icon names. */
const KIND_ICONS: Record<ActivityKind, string> = {
  'sign-in': 'i-ph:sign-in',
  people: 'i-ph:users-three',
  projects: 'i-ph:folder-simple',
  apps: 'i-ph:rocket-launch',
  workspace: 'i-ph:sliders-horizontal',
  ...(Object.fromEntries(cloudExtension.activityKinds.map((kind) => [kind.id, kind.icon])) as Record<
    (typeof cloudExtension.activityKinds)[number]['id'],
    string
  >),
};

const ACTION_ICONS: Partial<Record<AuditAction, string>> = {
  'login.failure': 'i-ph:warning-circle',
  'login.throttled': 'i-ph:shield-warning',
  logout: 'i-ph:sign-out',
  'member.disable': 'i-ph:user-minus',
  'member.enable': 'i-ph:user-check',
  'invite.create': 'i-ph:envelope-simple',
  'invite.accept': 'i-ph:user-plus',
  'invite.revoke': 'i-ph:x-circle',
  'owner.transfer': 'i-ph:crown-simple',
  'password.change': 'i-ph:key',
  'reset.create': 'i-ph:key',
  'reset.redeem': 'i-ph:key',
  'project.delete': 'i-ph:trash',
};

function EntryRow({ entry }: { entry: ActivityEntry }) {
  const kind = activityKind(entry.action);
  const alert = ALERT_ACTIONS.has(entry.action);
  const who = entry.actor_name ?? entry.actor_email ?? 'Someone';

  return (
    <li className="flex items-start gap-3 border-b border-devr-elements-borderColor px-4 py-3 last:border-b-0 sm:px-5">
      <span
        aria-hidden="true"
        className={classNames(
          'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
          alert
            ? 'bg-red-500/10 text-red-600 dark:text-red-400'
            : 'bg-devr-elements-background-depth-2 text-devr-elements-textSecondary',
        )}
      >
        <span className={classNames(ACTION_ICONS[entry.action] ?? KIND_ICONS[kind], 'text-[16px]')} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] leading-snug text-devr-elements-textPrimary">
          <span className="font-medium">{who}</span>{' '}
          <span className={alert ? 'text-red-600 dark:text-red-400' : 'text-devr-elements-textSecondary'}>
            {(AUDIT_LABELS[entry.action] ?? entry.action).replace(/^./, (first) => first.toLowerCase())}
          </span>
          {entry.target ? <span className="break-all text-devr-elements-textPrimary"> · {entry.target}</span> : null}
        </p>
        <p className="mt-0.5 text-[12px] text-devr-elements-textTertiary">
          {ACTIVITY_KIND_LABELS[kind]}
          {entry.ip ? ` · ${entry.ip}` : ''}
          {entry.actor_name && entry.actor_email ? (
            <span className="hidden sm:inline"> · {entry.actor_email}</span>
          ) : null}
        </p>
      </div>
      <span className="shrink-0 whitespace-nowrap pt-0.5 text-[12px] text-devr-elements-textTertiary">
        <TimeAgo value={entry.at} dateAfterDays={7} exactOnHover />
      </span>
    </li>
  );
}

export function SecurityActivity({ entries }: { entries: ActivityEntry[] }) {
  const [filter, setFilter] = useState<ActivityFilter>(EMPTY_ACTIVITY_FILTER);
  const [shown, setShown] = useState(ACTIVITY_PAGE);
  const hydrated = useHydrated();
  const people = useMemo(() => activityPeople(entries), [entries]);
  const matching = useMemo(() => filterActivity(entries, filter), [entries, filter]);
  const now = Date.now();

  useEffect(() => setShown(ACTIVITY_PAGE), [filter]);

  const groups = groupByHeading(matching.slice(0, shown), (entry) =>
    hydrated ? dayHeading(entry.at, now) : stableDate(entry.at),
  );

  const filtered = filter.kind !== 'all' || filter.person !== 'all';

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-devr-elements-textPrimary">Activity</h2>
          <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">
            Sign-ins, access changes and workspace changes, newest first.
          </p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <PillSelect
          aria-label="Filter by type"
          value={filter.kind}
          onChange={({ target }) =>
            setFilter((current) => ({ ...current, kind: target.value as ActivityFilter['kind'] }))
          }
          className="max-w-full"
        >
          <option value="all">All activity</option>
          {ACTIVITY_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {ACTIVITY_KIND_LABELS[kind]}
            </option>
          ))}
        </PillSelect>
        <PillSelect
          aria-label="Filter by person"
          value={filter.person}
          onChange={({ target }) => setFilter((current) => ({ ...current, person: target.value }))}
          className="max-w-full"
        >
          <option value="all">Everyone</option>
          {people.map((person) => (
            <option key={person.email} value={person.email}>
              {person.name}
            </option>
          ))}
        </PillSelect>
        {filtered ? (
          <button type="button" className={quietButton} onClick={() => setFilter(EMPTY_ACTIVITY_FILTER)}>
            Clear
          </button>
        ) : null}
        <span className="ml-auto text-[12.5px] tabular-nums text-devr-elements-textTertiary" aria-live="polite">
          {matching.length} {matching.length === 1 ? 'entry' : 'entries'}
        </span>
      </div>

      <div className="mt-4 overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-sm)]">
        {matching.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <span
              aria-hidden="true"
              className="i-ph:clock-counter-clockwise text-[28px] text-devr-elements-textTertiary"
            />
            <p className="mt-2 text-[14px] font-medium text-devr-elements-textPrimary">
              {entries.length === 0 ? 'Nothing recorded yet' : 'Nothing matches'}
            </p>
            <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">
              {entries.length === 0
                ? 'Sign-ins and changes to the team will show up here.'
                : 'Try another type or person.'}
            </p>
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.heading} aria-label={group.heading}>
              <h3 className="border-b border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-4 py-2 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-devr-elements-textTertiary sm:px-5">
                {group.heading}
              </h3>
              <ul>
                {group.entries.map((entry) => (
                  <EntryRow key={entry.id} entry={entry} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>

      {matching.length > shown ? (
        <div className="mt-4 flex justify-center">
          <button type="button" className={secondaryButton} onClick={() => setShown((count) => count + ACTIVITY_PAGE)}>
            Show more ({matching.length - shown} older)
          </button>
        </div>
      ) : null}
    </div>
  );
}
