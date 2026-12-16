import { Form } from 'react-router';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { LocalDateTime } from '~/components/ui/TimeAgo';
import { localDateTime } from '~/lib/team/time-ago';
import { classNames } from '~/utils/classNames';

/*
 * The app page's Backups card: copies of Prod's data taken before every
 * promote and roll back, each restorable in one click (with a confirmation).
 * Apps on their own server say plainly that their database isn't backed up
 * by Devr yet.
 */

interface BackupSummary {
  id: string;
  reason: 'publish' | 'rollback' | 'before-restore';
  releaseNumber: number | null;
  createdBy: string | null;
  createdAt: string;
  users: number;
  records: number;
  files: number;
  bytes: number;
}

interface AppBackupsState {
  backups: BackupSummary[];
  canRestore: boolean;
  ownServer: boolean;
}

const REASON: Record<BackupSummary['reason'], string> = {
  publish: 'Before promoting to Prod',
  rollback: 'Before rolling Prod back',
  'before-restore': 'Before a restore',
};

function size(bytes: number) {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

export function BackupsCard({ state, action, busy }: { state: AppBackupsState; action: string; busy: boolean }) {
  return (
    <section
      aria-labelledby="backups-title"
      className="mt-6 rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-5"
    >
      <h2 id="backups-title" className="text-[16px] font-semibold text-devr-elements-textPrimary">
        Backups
      </h2>
      <p className="mt-1 text-[13px] text-devr-elements-textSecondary">
        Before every promote or roll back, Devr keeps a copy of Prod’s people, records and file details. The newest 20
        are kept. File contents themselves are not copied.
      </p>

      {state.ownServer ? (
        <p className="mt-3 rounded-[12px] bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-800 dark:text-amber-300">
          <span className="font-medium">Coming soon for this app’s own database.</span> Devr can’t back up the database
          on the app’s own server yet. Until then, every publish checks database updates first and stops if one would
          delete saved data.
        </p>
      ) : null}

      {state.backups.length === 0 ? (
        <p className="mt-3 text-[13px] text-devr-elements-textTertiary">
          No backups yet. The first one is taken the next time Prod changes, once it has people or data.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-devr-elements-borderColor border-y border-devr-elements-borderColor">
          {state.backups.map((backup) => (
            <li key={backup.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <span className="i-ph:archive text-[18px] text-devr-elements-textTertiary" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-devr-elements-textPrimary">
                  <LocalDateTime value={backup.createdAt} />
                  <span className="ml-2 text-[12px] font-normal text-devr-elements-textSecondary">
                    {REASON[backup.reason] ?? 'Backup'}
                    {backup.releaseNumber ? ` · Prod was on #${backup.releaseNumber}` : ''}
                  </span>
                </p>
                <p className="text-[12px] text-devr-elements-textTertiary">
                  {[
                    backup.createdBy ? `by ${backup.createdBy}` : null,
                    plural(backup.users, 'person', 'people'),
                    plural(backup.records, 'record'),
                    plural(backup.files, 'file'),
                    size(backup.bytes),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              {state.canRestore ? (
                <Form
                  method="post"
                  action={action}
                  onSubmit={(event) => {
                    const form = event.currentTarget;

                    if (form.dataset.confirmed === 'yes') {
                      delete form.dataset.confirmed;
                      return;
                    }

                    event.preventDefault();
                    void confirmAction({
                      title: 'Restore Prod data from this backup?',
                      description: `Prod’s people, records and file details go back to how they were on ${localDateTime(backup.createdAt)} (${plural(backup.users, 'person', 'people')}, ${plural(backup.records, 'record')}). Anything added or changed since is replaced.\n\nDevr backs up the data as it is now first, so you can undo this from this list.`,
                      confirmLabel: 'Restore',
                      destructive: true,
                    }).then((ok) => {
                      if (ok) {
                        form.dataset.confirmed = 'yes';
                        form.requestSubmit();
                      }
                    });
                  }}
                >
                  <input type="hidden" name="intent" value="restore-backup" />
                  <input type="hidden" name="backupId" value={backup.id} />
                  <button
                    type="submit"
                    disabled={busy}
                    className={classNames(
                      'inline-flex h-7 items-center rounded-full border border-devr-elements-borderColor bg-transparent px-2.5 text-[12px] text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 disabled:opacity-50',
                    )}
                  >
                    Restore
                  </button>
                </Form>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {!state.canRestore && state.backups.length > 0 ? (
        <p className="mt-2 text-[12px] text-devr-elements-textTertiary">
          Only the project owner or an admin can restore Prod data.
        </p>
      ) : null}
    </section>
  );
}
