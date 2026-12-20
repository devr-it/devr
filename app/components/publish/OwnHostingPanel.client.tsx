import { useState } from 'react';
import { toast } from 'react-toastify';
import { StatusPill, StepList, UrlRow } from './InfraParts';
import { infraRequest } from './useInfra';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { callStore } from '~/lib/persistence/storage/db';
import { workbenchStore } from '~/lib/stores/workspace/workbench';
import { timeLeft, type InfraView } from '~/lib/team/infra';
import type { MigrationReview } from '~/lib/team/migration-safety';
import { userMessage } from '~/utils/userMessage';

/*
 * Publish with own hosting: the first Publish gives the app its own code
 * repository, database and server; later ones ship the latest version.
 * Progress is polled by useInfra (in PublishButton).
 */

/** Last-error banner colours: red once publishing has failed, amber for a passing warning. */
const NOTICE = {
  failed: 'bg-red-500/10 text-red-700 dark:text-red-300',
  warning: 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
};

/** The server publishes the project's saved files, so save what is on screen first (manual edits included). */
export async function saveLatestFiles(projectId: string) {
  await workbenchStore.waitForExecutionQueue?.();

  type Saved = { chatIndex?: string; summary?: string } | null;

  const chatId = projectId;
  const previous = await callStore<Saved>('getSnapshot', { chatId });

  // Keep the chat position and summary that were saved; only the files move forward.
  await callStore('setSnapshot', {
    chatId,
    snapshot: { chatIndex: previous?.chatIndex ?? '', summary: previous?.summary, files: workbenchStore.files.get() },
  });
}

async function loadMigrationReview(projectId: string): Promise<MigrationReview> {
  const response = await fetch(`/api/infra?project=${encodeURIComponent(projectId)}&view=migrations`);
  const data = (await response.json().catch(() => ({}))) as MigrationReview & { error?: string };

  if (!response.ok) {
    throw new Error(data.error || 'Could not check the database update. Try again.');
  }

  return data;
}

function reviewFrom(error: unknown): MigrationReview | null {
  const review = (error as { data?: { migrations?: MigrationReview } } | null)?.data?.migrations;
  return review && Array.isArray(review.findings) && review.findings.length > 0 ? review : null;
}

/*
 * Shown instead of publishing when the new database update would delete
 * people's data: what it would delete, in plain words, and two ways on.
 */
function DataSafetyPanel({
  review,
  slug,
  busy,
  onPublishAnyway,
  onDismiss,
}: {
  review: MigrationReview;
  slug: string | null;
  busy: boolean;
  onPublishAnyway: (migrations: string[]) => void;
  onDismiss: () => void;
}) {
  const migrations = [...new Set(review.findings.map((finding) => finding.migration))];

  const publishAnyway = async () => {
    const ok = await confirmAction({
      title: 'Publish and lose this data?',
      description: [
        ...review.findings.map((finding) => finding.explanation),
        '',
        'Devr can’t back up this app’s own database yet, so this can’t be undone.',
      ].join('\n'),
      confirmLabel: 'Publish anyway',
      destructive: true,
      typeToConfirm: slug ?? 'delete data',
    });

    if (ok) {
      onPublishAnyway(migrations);
    }
  };

  return (
    <div role="alert" className="rounded-[12px] bg-red-500/10 px-3 py-2.5 text-[12.5px] text-red-800 dark:text-red-200">
      <p className="flex items-center gap-1.5 font-medium">
        <span className="i-ph:shield-warning" aria-hidden="true" />
        Publishing paused to protect your data
      </p>
      <ul className="mt-1.5 space-y-1">
        {review.findings.map((finding, index) => (
          <li key={index}>
            {finding.explanation}
            <span className="block text-[11px] opacity-70">drizzle/{finding.migration}.sql</span>
          </li>
        ))}
      </ul>
      {review.baselineUnknown ? (
        <p className="mt-1.5 text-[11.5px] opacity-80">
          Devr started tracking this app’s database updates after it went live, so it assumed the updates written before
          then already ran.
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {review.prompt ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              document.dispatchEvent(new CustomEvent('studio:send-prompt', { detail: review.prompt }));
              onDismiss();
            }}
            className="rounded-full bg-accent-500 px-3 py-1 text-[11.5px] font-medium text-onaccent hover:bg-accent-600 disabled:opacity-60"
          >
            Ask the AI to make it safe
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => void publishAnyway()}
          className="rounded-full border border-red-500/40 bg-transparent px-3 py-1 text-[11.5px] text-red-700 hover:bg-red-500/10 disabled:opacity-60 dark:text-red-300"
        >
          Publish anyway
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-full bg-transparent px-2 py-1 text-[11.5px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
        >
          Not now
        </button>
      </div>
    </div>
  );
}

const primary =
  'inline-flex flex-1 items-center justify-center gap-1.5 h-9 rounded-[10px] bg-accent-500 px-3 text-[13px] font-medium text-onaccent hover:bg-accent-600 disabled:opacity-60';

export function OwnHostingPanel({
  projectId,
  projectName,
  view,
  onChange,
  slug,
  isStreaming,
}: {
  projectId: string;
  projectName: string | undefined;
  view: InfraView;
  onChange: (view: InfraView) => void;
  slug: string | null;

  /** The AI is still writing; publishing waits until it finishes. */
  isStreaming?: boolean;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<MigrationReview | null>(null);
  const infra = view.infra;

  /** `acknowledged`: the risky migrations the person confirmed losing data for. */
  const publish = async (acknowledged?: string[]) => {
    setBusy(infra ? 'Publishing…' : 'Starting…');

    try {
      await saveLatestFiles(projectId);

      // A live app: check the new database updates for data loss before anything goes out.
      if (infra && !acknowledged) {
        setBusy('Checking the database update…');

        const found = await loadMigrationReview(projectId);

        if (found.findings.length > 0) {
          setReview(found);
          return;
        }

        setBusy('Publishing…');
      }

      const next = await infraRequest({ op: 'publish', project: projectId, note: projectName || null, acknowledged });
      setReview(null);
      onChange(next);
      toast.success(
        infra
          ? 'Publishing your latest changes. The live app updates in a few minutes.'
          : 'Setting up your app. This takes a few minutes the first time.',
      );
    } catch (error) {
      const found = reviewFrom(error);

      if (found) {
        setReview(found);
      } else {
        toast.error(userMessage(error, 'Could not publish. Try again.'));
      }
    } finally {
      setBusy(null);
    }
  };

  if (!infra) {
    const full = view.limit.used >= view.limit.max;

    return (
      <section aria-labelledby="own-hosting-title" className="space-y-3">
        <div className="rounded-[14px] bg-devr-elements-background-depth-2 px-3.5 py-3">
          <h4 id="own-hosting-title" className="text-[13px] font-semibold text-devr-elements-textPrimary">
            Your app gets its own server
          </h4>
          <p className="mt-1 text-[12.5px] leading-relaxed text-devr-elements-textSecondary">
            Publishing creates a private code repository, a database and two addresses: one to test and one your users
            open. The first time takes a few minutes.
          </p>
          <ul className="mt-2 space-y-1 text-[12px] text-devr-elements-textSecondary">
            {['Code repository', 'Database', 'Test and live addresses'].map((item) => (
              <li key={item} className="flex items-center gap-1.5">
                <span className="i-ph:check-circle text-green-600 dark:text-green-400" aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>
        </div>

        {!view.workerOnline ? (
          <p className="rounded-[10px] bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-300">
            The background service isn’t running right now, so setup will start as soon as it is back.
            {view.isAdmin ? ' Check the devr-worker service.' : ''}
          </p>
        ) : null}

        {!view.canManage ? (
          <p className="text-[12px] text-devr-elements-textTertiary">
            Only the project owner or an admin can publish this app.
          </p>
        ) : full ? (
          <p className="rounded-[10px] bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-300">
            This workspace has {view.limit.used} of {view.limit.max} live apps. Archive one you no longer need, or ask
            an admin to raise the limit.
          </p>
        ) : (
          <button
            type="button"
            className={primary}
            disabled={Boolean(busy) || isStreaming}
            title={isStreaming ? 'Wait for the current reply to finish' : undefined}
            onClick={() => void publish()}
          >
            {busy ? (
              <span className="i-svg-spinners:90-ring-with-bg text-sm" aria-hidden="true" />
            ) : (
              <span className="i-ph:rocket-launch" aria-hidden="true" />
            )}
            {busy ?? 'Publish'}
          </button>
        )}
      </section>
    );
  }

  if (infra.status === 'archived') {
    return (
      <section className="rounded-[14px] bg-devr-elements-background-depth-2 px-3.5 py-3 text-[12.5px]">
        <p className="font-medium text-devr-elements-textPrimary">This app is archived</p>
        <p className="mt-1 text-devr-elements-textSecondary">
          Its server is stopped and it will be removed in {timeLeft(infra.deleteAfter)}. You can restore it until then.
        </p>
        {slug ? (
          <a href={`/apps/${slug}`} className="mt-2 inline-block font-medium text-accent-600 dark:text-accent-400">
            Open the app’s page →
          </a>
        ) : null}
      </section>
    );
  }

  const settingUp = infra.status === 'queued' || infra.status === 'provisioning';
  const failed = infra.status === 'needs_attention';
  const running = infra.tasks.find((task) => task.state === 'running' || task.state === 'waiting');

  return (
    <section className="space-y-3" aria-live="polite">
      {settingUp || failed ? (
        <div className="rounded-[14px] bg-devr-elements-background-depth-2 px-3.5 py-3">
          <StepList infra={infra} />
          {settingUp && !view.workerOnline ? (
            <p className="mt-3 text-[12px] text-amber-800 dark:text-amber-300">
              Waiting for the background service to start.
            </p>
          ) : null}
        </div>
      ) : (
        <div className="divide-y divide-devr-elements-borderColor border-y border-devr-elements-borderColor">
          <UrlRow label="Live" tone="live" url={infra.liveUrl} hint="What your users open" />
          <UrlRow label="Test" tone="test" url={infra.devUrl} hint="Updates after every change" />
        </div>
      )}

      {!settingUp && !failed ? (
        <div className="flex items-center gap-2 text-[12px] text-devr-elements-textSecondary">
          <StatusPill tone={infra.deploy.tone} label={infra.deploy.label} />
          {running ? <span className="truncate">{running.label}…</span> : null}
          {infra.repoUrl ? (
            <a
              href={infra.repoUrl}
              target="_blank"
              rel="noreferrer"
              className="ml-auto inline-flex items-center gap-1 text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
            >
              <span className="i-ph:github-logo" aria-hidden="true" /> Code
            </a>
          ) : null}
        </div>
      ) : null}

      {infra.lastError ? (
        <p role="status" className={`rounded-[10px] px-3 py-2 text-[12px] ${failed ? NOTICE.failed : NOTICE.warning}`}>
          {infra.lastError}
        </p>
      ) : null}

      {review && view.canManage ? (
        <DataSafetyPanel
          review={review}
          slug={slug}
          busy={Boolean(busy)}
          onPublishAnyway={(migrations) => void publish(migrations)}
          onDismiss={() => setReview(null)}
        />
      ) : null}

      {view.canManage && !settingUp ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={primary}
            disabled={Boolean(busy) || isStreaming || Boolean(running && running.kind === 'publish')}
            title={isStreaming ? 'Wait for the current reply to finish' : undefined}
            onClick={() => void publish()}
          >
            {busy ? (
              <span className="i-svg-spinners:90-ring-with-bg text-sm" aria-hidden="true" />
            ) : (
              <span className={failed ? 'i-ph:arrow-clockwise' : 'i-ph:rocket-launch'} aria-hidden="true" />
            )}
            {busy ?? (failed ? 'Try again' : 'Publish changes')}
          </button>
          {slug ? (
            <a
              href={`/apps/${slug}`}
              className="inline-flex h-9 items-center justify-center rounded-[10px] border border-devr-elements-borderColor px-3 text-[13px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2"
            >
              Manage
            </a>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
