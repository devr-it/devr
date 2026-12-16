import { useId, useState } from 'react';
import { toast } from 'react-toastify';
import { StatusPill } from './InfraParts';
import { infraRequest } from './useInfra';
import { StackLogos } from '~/components/hosting/StackLogos';
import { IssueList, SlotPicker } from '~/components/hosting/WhereAppsGo';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { ServiceLogo } from '~/components/ui/ServiceLogo';
import { TimeAgo } from '~/components/ui/TimeAgo';
import {
  checkStack,
  CONNECTIONS,
  providerInfo,
  publishPanelState,
  SLOT_LABELS,
  SLOTS,
  stackSummary,
  type GithubExportSummary,
  type ProjectHostingView,
  type Stack,
  type StackAdvice,
  type StackOption,
} from '~/lib/team/hosting';
import type { InfraView } from '~/lib/team/infra';
import { classNames } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

/*
 * Per-app "where it goes": the top of the Publish panel. With Pick for me it
 * says what Devr picked and why ("Devr picked: Railway (app +
 * database), because your app has its own server"); in Ask mode it shows the
 * recommendation and one or two other options to accept in one click;
 * otherwise "Publishing to: …". Change opens the slots for the owner or an
 * admin. Also the status of the latest code export (Publish panel, app's
 * page, Apps list).
 */

const link =
  'rounded bg-transparent font-medium text-accent-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/50 dark:text-accent-400';

export function exportTone(status: GithubExportSummary['status']): 'good' | 'busy' | 'bad' {
  return status === 'published' ? 'good' : status === 'failed' ? 'bad' : 'busy';
}

export function exportLabel(status: GithubExportSummary['status']): string {
  switch (status) {
    case 'published':
      return 'Saved';
    case 'failed':
      return 'Didn’t save';
    case 'publishing':
      return 'Saving';
    default:
      return 'Waiting';
  }
}

export function CodeExportStatus({ summary, compact = false }: { summary: GithubExportSummary; compact?: boolean }) {
  return (
    <div className={classNames('min-w-0 text-[12.5px]', compact ? '' : 'space-y-1')}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <ServiceLogo id="github" size="xs" />
        <StatusPill tone={exportTone(summary.status)} label={exportLabel(summary.status)} />
        {summary.repoUrl ? (
          <a
            href={summary.repoUrl}
            target="_blank"
            rel="noreferrer"
            className="min-w-0 truncate text-devr-elements-textPrimary hover:text-accent-600 dark:hover:text-accent-400"
          >
            {summary.where}
            <span className="sr-only"> (opens GitHub in a new tab)</span>
          </a>
        ) : (
          <span className="min-w-0 truncate text-devr-elements-textSecondary">{summary.where}</span>
        )}
        {summary.publishedAt && summary.status === 'published' ? (
          <span className="shrink-0 text-devr-elements-textTertiary">
            <TimeAgo value={summary.publishedAt} dateAfterDays={1} />
          </span>
        ) : null}
      </div>
      {!compact && summary.error ? (
        <p className="rounded-[10px] bg-red-500/10 px-3 py-2 text-red-700 dark:text-red-300">{summary.error}</p>
      ) : null}
      {!compact && summary.commitUrl && summary.status === 'published' ? (
        <a href={summary.commitUrl} target="_blank" rel="noreferrer" className={link}>
          See the latest change on GitHub<span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : null}
    </div>
  );
}

const pickButton =
  'inline-flex h-8 items-center rounded-full bg-accent-500 px-3 text-[12.5px] font-medium text-onaccent hover:bg-accent-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/50 disabled:opacity-50';

const plainButton =
  'inline-flex h-8 items-center rounded-full border border-devr-elements-borderColor bg-transparent px-3 text-[12.5px] text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/50 disabled:opacity-50';

function connectionNames(ids: string[]): string {
  const names = ids.map((id) => CONNECTIONS.find((item) => item.id === id)?.label ?? id);
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "Needs setup: connect Railway and GitHub" for an option that can't be used yet. */
function SetupNote({ option }: { option: StackOption }) {
  if (option.ready) {
    return null;
  }

  return (
    <span className="rounded-full bg-devr-elements-background-depth-3 px-2 py-0.5 text-[11px] font-medium text-devr-elements-textTertiary">
      Needs setup: connect {connectionNames(option.needsSetup)}
    </span>
  );
}

/** Saves this app's choice; asks first when that moves an app off its own Railway hosting. */
function useStackSaver(
  projectId: string,
  hosting: ProjectHostingView,
  live: boolean,
  onChange: (view: InfraView) => void,
) {
  const [busy, setBusy] = useState(false);

  const send = async (body: Record<string, unknown>, done: string, next?: Stack): Promise<boolean> => {
    if (live && hosting.stack.compute === 'railway' && next && next.compute !== 'railway') {
      const ok = await confirmAction({
        title: 'Move this app off Railway?',
        description: `New publishes go to ${providerInfo('compute', next.compute).label}. The app’s Railway server keeps running until you archive it on the app’s page.`,
        confirmLabel: 'Move it',
      });

      if (!ok) {
        return false;
      }
    }

    setBusy(true);

    try {
      onChange(await infraRequest({ op: 'stack', project: projectId, ...body }));
      toast.success(done);

      return true;
    } catch (error) {
      toast.error(userMessage(error, 'Could not save. Try again.'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { busy, send };
}

function StackEditor({
  projectId,
  hosting,
  live,
  onChange,
  onDone,
}: {
  projectId: string;
  hosting: ProjectHostingView;
  live: boolean;
  onChange: (view: InfraView) => void;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState<Stack>(hosting.stack);
  const { busy, send } = useStackSaver(projectId, hosting, live, onChange);
  const issues = checkStack(draft);

  const save = async (body: Record<string, unknown>, done: string, next?: Stack) => {
    if (await send(body, done, next)) {
      onDone();
    }
  };

  return (
    <div className="mt-2 rounded-[14px] border border-devr-elements-borderColor">
      {hosting.advice && hosting.choice !== 'pick' ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-devr-elements-borderColor px-3.5 py-3 text-[12.5px]">
          <span aria-hidden="true" className="i-ph:sparkle text-accent-600 dark:text-accent-400" />
          <span className="min-w-0 flex-1 text-devr-elements-textSecondary">
            Pick for me would choose{' '}
            <span className="font-medium text-devr-elements-textPrimary">{hosting.advice.headline}</span>.
          </span>
          <button
            type="button"
            className={plainButton}
            disabled={busy}
            onClick={() =>
              void save({ pick: true }, 'Devr picks where this app goes from now on.', hosting.advice?.stack)
            }
          >
            Pick for me
          </button>
        </div>
      ) : null}
      <div>
        {SLOTS.map((slot) => (
          <SlotPicker
            key={slot}
            dense
            slot={slot}
            value={draft[slot]}
            ready={hosting.ready[slot]}
            onChange={(id) => setDraft((current) => ({ ...current, [slot]: id }) as Stack)}
          />
        ))}
      </div>
      <div className="space-y-2 border-t border-devr-elements-borderColor px-3.5 py-3">
        <IssueList issues={issues.filter((issue) => issue.level !== 'info')} />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || issues.some((issue) => issue.level === 'error')}
            onClick={() => void save({ stack: draft }, 'Saved. This app publishes there from now on.', draft)}
            className={pickButton}
          >
            Save for this app
          </button>
          {!hosting.inherited ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void save({ reset: true }, 'This app follows the workspace’s choice again.')}
              className={plainButton}
            >
              Use the workspace’s choice
            </button>
          ) : null}
          <button type="button" onClick={onDone} className={classNames(link, 'ml-auto text-[12.5px]')}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/** Ask mode: the recommendation first, with one or two other options, one click each. */
function Recommendation({
  projectId,
  hosting,
  advice,
  live,
  onChange,
  onCustomize,
}: {
  projectId: string;
  hosting: ProjectHostingView;
  advice: StackAdvice;
  live: boolean;
  onChange: (view: InfraView) => void;
  onCustomize: () => void;
}) {
  const { busy, send } = useStackSaver(projectId, hosting, live, onChange);
  const titleId = useId();
  const alternatives = advice.alternatives.filter((option) => !option.comingSoon);

  const use = (option: StackOption) =>
    void send({ stack: option.stack }, `Saved. This app publishes to ${option.headline}.`, option.stack);

  return (
    <section
      aria-labelledby={titleId}
      className="rounded-[14px] border border-accent-500/40 bg-accent-500/[0.05] px-3.5 py-3 text-[12.5px]"
    >
      <p id={titleId} className="flex items-center gap-1.5 font-medium text-accent-700 dark:text-accent-300">
        <span aria-hidden="true" className="i-ph:sparkle" />
        Recommended for this app
      </p>
      <p className="mt-1 text-[14px] font-semibold text-devr-elements-textPrimary">{advice.headline}</p>
      <p className="mt-0.5 text-devr-elements-textSecondary">Because {advice.reason}.</p>
      {!advice.ready ? (
        <p className="mt-2 rounded-[10px] bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-300">
          {advice.reasons[advice.reasons.length - 1]} An admin can do this in Settings → Where your apps go.
        </p>
      ) : null}
      {hosting.canChange ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <button type="button" className={pickButton} disabled={busy || !advice.ready} onClick={() => use(advice)}>
            Use this
          </button>
          <button type="button" onClick={onCustomize} className={classNames(link, 'text-[12.5px]')}>
            Choose each part
          </button>
        </div>
      ) : (
        <p className="mt-2 text-devr-elements-textTertiary">The owner or an admin chooses where this app goes.</p>
      )}
      {alternatives.length > 0 ? (
        <div className="mt-3 border-t border-devr-elements-borderColor pt-2.5">
          <p className="mb-1.5 text-[11.5px] font-medium uppercase tracking-wide text-devr-elements-textTertiary">
            Other options
          </p>
          <ul className="space-y-2">
            {alternatives.map((option) => (
              <li key={option.headline} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="font-medium text-devr-elements-textPrimary">{option.headline}</span>
                  <span className="text-devr-elements-textTertiary"> · {option.reason}</span>
                </span>
                {option.ready && hosting.canChange ? (
                  <button type="button" className={plainButton} disabled={busy} onClick={() => use(option)}>
                    Use this
                  </button>
                ) : (
                  <SetupNote option={option} />
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/**
 * The top of the Publish panel: the recommendation to accept (Ask mode), what
 * Devr picked (Pick for me), or where the app goes; Change for the owner
 * or an admin, and the reasons Publish can't go ahead.
 */
export function StackLine({
  projectId,
  hosting,
  live = false,
  onChange,
}: {
  projectId: string;
  hosting: ProjectHostingView;
  live?: boolean;
  onChange: (view: InfraView) => void;
}) {
  const [editing, setEditing] = useState(false);
  const blocking = hosting.issues.filter((issue) => issue.level === 'error');
  const state = publishPanelState(hosting);

  // Devr Cloud: Devr runs the app on its own accounts, with nothing to choose or connect.
  if (hosting.platformRuns) {
    return (
      <div className="mb-3">
        <div className="flex items-start gap-2 rounded-[12px] bg-devr-elements-background-depth-2 px-3 py-2 text-[12.5px]">
          <span
            aria-hidden="true"
            className="i-ph:rocket-launch mt-0.5 shrink-0 text-accent-600 dark:text-accent-400"
          />
          <p className="min-w-0 flex-1 text-devr-elements-textSecondary">
            Goes live on <span className="font-medium text-devr-elements-textPrimary">Devr</span>
            {hosting.stack.compute === 'devr' ? ', with its data built in.' : ', on a server of its own.'}
          </p>
        </div>
        {blocking.length > 0 ? (
          <div className="mt-2">
            <IssueList issues={blocking} />
          </div>
        ) : null}
      </div>
    );
  }

  if (state === 'ask' && hosting.advice && !editing) {
    return (
      <div className="mb-3">
        <Recommendation
          projectId={projectId}
          hosting={hosting}
          advice={hosting.advice}
          live={live}
          onChange={onChange}
          onCustomize={() => setEditing(true)}
        />
      </div>
    );
  }

  return (
    <div className="mb-3">
      <div className="flex items-start gap-2 rounded-[12px] bg-devr-elements-background-depth-2 px-3 py-2 text-[12.5px]">
        <span
          aria-hidden="true"
          className={classNames(
            'mt-0.5 shrink-0',
            state === 'picked' ? 'i-ph:sparkle text-accent-600 dark:text-accent-400' : 'i-ph:map-pin',
            state === 'picked' ? '' : 'text-devr-elements-textSecondary',
          )}
        />
        {state === 'picked' && hosting.advice ? (
          <p className="min-w-0 flex-1 text-devr-elements-textSecondary">
            Devr picked: <span className="font-medium text-devr-elements-textPrimary">{hosting.advice.headline}</span>,
            because {hosting.advice.reason}.
            {hosting.stack.code === 'github' && hosting.codeWhere ? (
              <span className="block text-[11.5px] text-devr-elements-textTertiary">
                Code on GitHub: {hosting.codeWhere}
              </span>
            ) : null}
          </p>
        ) : (
          <p className="min-w-0 flex-1 text-devr-elements-textSecondary">
            Publishing to: <span className="font-medium text-devr-elements-textPrimary">{stackSummary(hosting)}</span>
            {hosting.stack.database !== 'devr' ? (
              <span className="block text-[11.5px] text-devr-elements-textTertiary">
                {SLOT_LABELS.database.label}: {providerInfo('database', hosting.stack.database).label}
              </span>
            ) : null}
          </p>
        )}
        <StackLogos stack={hosting.stack} />
        {hosting.canChange && !editing ? (
          <button type="button" onClick={() => setEditing(true)} className={classNames(link, 'shrink-0')}>
            Change
          </button>
        ) : null}
      </div>
      {editing ? (
        <StackEditor
          projectId={projectId}
          hosting={hosting}
          live={live}
          onChange={onChange}
          onDone={() => setEditing(false)}
        />
      ) : blocking.length > 0 ? (
        <div className="mt-2">
          <IssueList issues={blocking} />
        </div>
      ) : null}
    </div>
  );
}
