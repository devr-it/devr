import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { StatusPill, UrlRow } from './InfraParts';
import { CodeExportStatus } from './StackParts';
import { infraRequest, useInfra } from './useInfra';
import { TimeAgo } from '~/components/ui/TimeAgo';
import { timeLeft, type InfraDetails, type InfraSummary, type InfraView } from '~/lib/team/infra';
import { classNames } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

/*
 * The app's page: its own hosting (status, test and live addresses, code
 * repository, recent deploys, redeploy, roll back, custom domains, archive).
 * Renders nothing for apps that only use the shared app host.
 */

const button =
  'inline-flex h-8 items-center gap-1.5 rounded-full border border-devr-elements-borderColor bg-transparent px-3 text-[12.5px] font-medium text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2 disabled:opacity-50';

const ERROR_TONE = {
  severe: 'bg-red-500/10 text-red-700 dark:text-red-300',
  mild: 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
};

/** A failing app gets the red banner; a warning on an otherwise working app gets amber. */
const errorTone = (infra: InfraSummary) => (infra.status === 'needs_attention' ? 'severe' : 'mild');

const card = 'rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-5';

/** How long an unanswered "are you sure?" stays up before folding back. */
const ASK_WINDOW_MS = 5000;

const CONFIRM_TONE = {
  danger: 'bg-red-600 hover:bg-red-700',
  normal: 'bg-accent-500 hover:bg-accent-600',
};

type ConfirmButtonProps = Record<'label' | 'confirmLabel', string> &
  Partial<Record<'disabled' | 'danger', boolean>> & { onConfirm(): void };

/** A button that asks once more inline instead of a browser dialog. */
function ConfirmButton(props: ConfirmButtonProps) {
  const [askedAt, setAskedAt] = useState<number | null>(null);

  // Fold the question away again if nobody answers it in time.
  useEffect(() => {
    if (askedAt === null) {
      return undefined;
    }

    const fold = window.setTimeout(() => setAskedAt(null), ASK_WINDOW_MS);

    return () => window.clearTimeout(fold);
  }, [askedAt]);

  const tone = props.danger ? 'danger' : 'normal';

  if (askedAt === null) {
    return (
      <button
        type="button"
        disabled={props.disabled}
        className={props.danger ? `${button} text-red-700 dark:text-red-300` : button}
        onClick={() => setAskedAt(Date.now())}
      >
        {props.label}
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        disabled={props.disabled}
        className={`inline-flex h-8 items-center rounded-full px-3 text-[12.5px] font-medium text-white disabled:opacity-50 ${CONFIRM_TONE[tone]}`}
        onClick={() => {
          setAskedAt(null);
          props.onConfirm();
        }}
      >
        {props.confirmLabel}
      </button>
      <button type="button" className={button} onClick={() => setAskedAt(null)}>
        Cancel
      </button>
    </span>
  );
}

/** Apps without their own Railway hosting: where they run, and their code on GitHub if it goes there. */
function WhereItGoesCard({ view }: { view: InfraView }) {
  const hosting = view.hosting;

  if (!hosting || (hosting.stack.code !== 'github' && !hosting.github)) {
    return null;
  }

  return (
    <section className={classNames(card, 'mt-6')} aria-labelledby="code-title">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="code-title" className="text-[16px] font-semibold text-devr-elements-textPrimary">
          Code
        </h2>
        <span className="text-[12.5px] text-devr-elements-textTertiary">
          Runs on the Devr app host · code kept on GitHub
        </span>
      </div>
      <p className="mt-1 text-[13px] text-devr-elements-textSecondary">
        Every publish also saves this app’s code to GitHub, so your developers or IT can take it from there. GitHub
        keeps the code; it doesn’t run the app.
      </p>
      <div className="mt-3">
        {hosting.github ? (
          <CodeExportStatus summary={hosting.github} />
        ) : (
          <p className="text-[12.5px] text-devr-elements-textTertiary">
            Not saved yet. It goes to {hosting.codeWhere ?? 'GitHub'} on the next publish.
          </p>
        )}
      </div>
    </section>
  );
}

export function HostingCard({ projectRef }: { projectRef: string }) {
  const { view, setView } = useInfra(projectRef, true);
  const [details, setDetails] = useState<InfraDetails | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [environment, setEnvironment] = useState<'production' | 'dev'>('production');
  const [busy, setBusy] = useState<string | null>(null);
  const [domain, setDomain] = useState('');
  const [logs, setLogs] = useState<string[] | null>(null);
  const infra = view?.infra ?? null;
  const hasHosting = Boolean(infra && infra.status !== 'queued' && infra.status !== 'archived');

  const loadDetails = useCallback(async () => {
    try {
      const response = await fetch(`/api/infra?project=${encodeURIComponent(projectRef)}&view=deployments`);
      const data = (await response.json().catch(() => ({}))) as InfraDetails & { error?: string };

      if (response.ok) {
        setDetails(data);
        setDetailsError(null);
      } else {
        setDetailsError(data.error ?? 'Could not load recent deploys.');
      }
    } catch {
      setDetailsError('Could not load recent deploys.');
    }
  }, [projectRef]);

  useEffect(() => {
    if (hasHosting) {
      void loadDetails();
    }
  }, [hasHosting, loadDetails, infra?.deploy.status]);

  if (!view) {
    return null;
  }

  if (!infra) {
    return <WhereItGoesCard view={view} />;
  }

  const act = async (label: string, body: Record<string, unknown>, done: string) => {
    setBusy(label);

    try {
      const next = await infraRequest<InfraView>({ project: projectRef, ...body });
      setView(next);
      toast.success(done);
      void loadDetails();
    } catch (error) {
      toast.error(userMessage(error, 'Something went wrong. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  const showLogs = async () => {
    setBusy('logs');

    try {
      const response = await fetch(`/api/infra?project=${encodeURIComponent(projectRef)}&view=logs&env=${environment}`);

      const data = (await response.json().catch(() => ({}))) as { lines?: { message: string }[]; error?: string };

      if (!response.ok) {
        throw new Error(data.error ?? 'Could not load the app’s messages.');
      }

      setLogs((data.lines ?? []).map((line) => line.message));
    } catch (error) {
      toast.error(userMessage(error, 'Could not load the app’s messages.'));
    } finally {
      setBusy(null);
    }
  };

  const manage = view.canManage;
  const deployments = details?.[environment] ?? [];

  if (infra.status === 'archived') {
    return (
      <section className={classNames(card, 'mt-6')} aria-labelledby="hosting-title">
        <h2 id="hosting-title" className="text-[16px] font-semibold text-devr-elements-textPrimary">
          Hosting
        </h2>
        <p className="mt-1 text-[13.5px] text-devr-elements-textSecondary">
          This app is archived: its server is stopped and its data is kept. It will be removed for good in{' '}
          {timeLeft(infra.deleteAfter)}.
        </p>
        {manage ? (
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() =>
              void act('restore', { op: 'restore' }, 'Restoring your app. It will be back in a few minutes.')
            }
            className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-accent-500 px-4 text-[13px] font-medium text-onaccent hover:bg-accent-600 disabled:opacity-60"
          >
            <span className="i-ph:arrow-counter-clockwise" aria-hidden="true" /> Restore app
          </button>
        ) : null}
      </section>
    );
  }

  return (
    <section className={classNames(card, 'mt-6')} aria-labelledby="hosting-title" aria-busy={Boolean(busy)}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="hosting-title" className="text-[16px] font-semibold text-devr-elements-textPrimary">
          Hosting
        </h2>
        <StatusPill
          tone={infra.status === 'needs_attention' ? 'bad' : infra.status === 'live' ? infra.deploy.tone : 'busy'}
          label={
            infra.status === 'needs_attention'
              ? 'Needs attention'
              : infra.status === 'live'
                ? infra.deploy.label
                : 'Setting up'
          }
        />
        {infra.repoUrl ? (
          <a
            href={infra.repoUrl}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex items-center gap-1 text-[12.5px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
          >
            <span className="i-ph:github-logo" aria-hidden="true" /> Code repository
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : null}
      </div>
      <p className="mt-1 text-[13px] text-devr-elements-textSecondary">
        This app runs on its own server with its own database. Test updates after every change; Live updates when you
        publish.
      </p>

      <div className="mt-3 divide-y divide-devr-elements-borderColor border-y border-devr-elements-borderColor">
        <UrlRow
          label="Live"
          tone="live"
          url={infra.liveUrl}
          hint={
            infra.liveAt ? (
              <>
                Live since <TimeAgo value={infra.liveAt} dateAfterDays={1} />
              </>
            ) : undefined
          }
        />
        <UrlRow label="Test" tone="test" url={infra.devUrl} />
      </div>

      {infra.lastError ? (
        <div role="status" className={`mt-3 rounded-[12px] px-3 py-2 text-[13px] ${ERROR_TONE[errorTone(infra)]}`}>
          <p>{infra.lastError}</p>
          {manage ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {infra.status === 'needs_attention' ? (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void act('retry', { op: 'retry' }, 'Trying the setup again.')}
                  className={button}
                >
                  Try again
                </button>
              ) : null}
              {hasHosting ? (
                <button type="button" disabled={Boolean(busy)} onClick={() => void showLogs()} className={button}>
                  See what went wrong
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {logs ? (
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between text-[12px] text-devr-elements-textSecondary">
            <span>The app’s last messages ({environment === 'production' ? 'Live' : 'Test'})</span>
            <button
              type="button"
              onClick={() => setLogs(null)}
              className="bg-transparent hover:text-devr-elements-textPrimary"
            >
              Hide
            </button>
          </div>
          <pre className="max-h-64 overflow-auto rounded-[12px] bg-devr-elements-background-depth-3 p-3 text-[11.5px] leading-relaxed text-devr-elements-textPrimary">
            {logs.length ? logs.join('\n') : 'Nothing yet.'}
          </pre>
        </div>
      ) : null}

      {hasHosting ? (
        <>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <h3 className="text-[14px] font-semibold text-devr-elements-textPrimary">Recent deploys</h3>
            <div className="inline-flex rounded-[10px] bg-devr-elements-background-depth-3 p-0.5" role="tablist">
              {(['production', 'dev'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={environment === key}
                  onClick={() => setEnvironment(key)}
                  className={classNames(
                    'h-7 rounded-[8px] px-3 text-[12px]',
                    environment === key
                      ? 'bg-devr-elements-background-depth-1 font-medium text-devr-elements-textPrimary shadow-sm'
                      : 'bg-transparent text-devr-elements-textSecondary',
                  )}
                >
                  {key === 'production' ? 'Live' : 'Test'}
                </button>
              ))}
            </div>
            {manage ? (
              <div className="ml-auto flex gap-2">
                <button type="button" disabled={Boolean(busy)} onClick={() => void showLogs()} className={button}>
                  <span className="i-ph:terminal-window" aria-hidden="true" /> Messages
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void act(
                      'redeploy',
                      { op: 'redeploy', environment },
                      environment === 'production' ? 'Restarting the live app.' : 'Restarting the test app.',
                    )
                  }
                  className={button}
                >
                  <span className="i-ph:arrow-clockwise" aria-hidden="true" /> Redeploy
                </button>
              </div>
            ) : null}
          </div>

          {detailsError ? (
            <p className="mt-2 text-[12.5px] text-devr-elements-textTertiary">{detailsError}</p>
          ) : !details ? (
            <p className="mt-2 text-[12.5px] text-devr-elements-textTertiary">Loading…</p>
          ) : deployments.length === 0 ? (
            <p className="mt-2 text-[12.5px] text-devr-elements-textTertiary">No deploys yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-devr-elements-borderColor">
              {deployments.map((item) => (
                <li key={item.ref} className="flex flex-wrap items-center gap-2 py-2">
                  <StatusPill
                    tone={item.current ? 'good' : item.tone === 'good' ? 'idle' : item.tone}
                    label={item.current ? 'Running now' : item.label}
                  />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-devr-elements-textPrimary">
                    {item.message ?? 'Update'}
                  </span>
                  <span className="text-[12px] text-devr-elements-textTertiary">
                    <TimeAgo value={item.createdAt} empty="" dateAfterDays={1} />
                  </span>
                  {manage &&
                  environment === 'production' &&
                  !item.current &&
                  item.tone !== 'bad' &&
                  item.tone !== 'busy' ? (
                    <ConfirmButton
                      label="Roll back"
                      confirmLabel="Go back to this version"
                      disabled={Boolean(busy)}
                      onConfirm={() =>
                        void act('rollback', { op: 'rollback', ref: item.ref }, 'Going back to that version.')
                      }
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          <div className="mt-5">
            <h3 className="text-[14px] font-semibold text-devr-elements-textPrimary">Your own domain</h3>
            {infra.domains.length > 0 ? (
              <ul className="mt-2 space-y-3">
                {infra.domains.map((entry) => (
                  <li key={entry.domain} className="rounded-[12px] bg-devr-elements-background-depth-2 p-3">
                    <p className="text-[13px] font-medium text-devr-elements-textPrimary">{entry.domain}</p>
                    {entry.records.length > 0 ? (
                      <>
                        <p className="mt-1 text-[12px] text-devr-elements-textSecondary">
                          Add {entry.records.length === 1 ? 'this record' : 'these records'} where you bought the
                          domain. The secure certificate is set up automatically once they are in place.
                        </p>
                        <table className="mt-2 w-full text-left text-[12px]">
                          <thead className="text-devr-elements-textTertiary">
                            <tr>
                              <th className="py-1 pr-3 font-medium">Type</th>
                              <th className="py-1 pr-3 font-medium">Name</th>
                              <th className="py-1 pr-3 font-medium">Value</th>
                              <th className="py-1 font-medium">Status</th>
                            </tr>
                          </thead>
                          <tbody className="font-mono text-devr-elements-textPrimary">
                            {entry.records.map((record, index) => (
                              <tr key={index}>
                                <td className="py-1 pr-3">{record.type}</td>
                                <td className="py-1 pr-3 break-all">{record.host}</td>
                                <td className="py-1 pr-3 break-all">{record.value}</td>
                                <td className="py-1 font-sans">
                                  {/valid|propagated|ok/i.test(record.status) ? 'Done' : 'Waiting'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-[12.5px] text-devr-elements-textSecondary">
                Use an address like app.yourcompany.com for the live app.
              </p>
            )}
            {manage ? (
              <form
                className="mt-3 flex flex-wrap gap-2"
                onSubmit={(event) => {
                  event.preventDefault();

                  if (domain.trim()) {
                    void act(
                      'domain',
                      { op: 'add-domain', domain: domain.trim() },
                      'Adding your domain. The records appear here in a moment.',
                    ).then(() => setDomain(''));
                  }
                }}
              >
                <label className="sr-only" htmlFor="custom-domain">
                  Domain
                </label>
                <input
                  id="custom-domain"
                  value={domain}
                  onChange={(event) => setDomain(event.target.value)}
                  placeholder="app.example.com"
                  autoComplete="off"
                  spellCheck={false}
                  className="h-9 min-w-56 flex-1 rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 px-3 text-[13px] text-devr-elements-textPrimary placeholder:text-devr-elements-textTertiary focus:outline-none focus:ring-2 focus:ring-accent-500/40"
                />
                <button type="submit" disabled={Boolean(busy) || !domain.trim()} className={classNames(button, 'h-9')}>
                  Add domain
                </button>
              </form>
            ) : null}
          </div>

          {manage ? (
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-devr-elements-borderColor pt-4">
              <p className="text-[12.5px] text-devr-elements-textSecondary">
                Archiving stops the app now and removes its server and database after 7 days. You can restore it until
                then.
              </p>
              <ConfirmButton
                label="Archive app"
                confirmLabel="Stop and archive"
                danger
                disabled={Boolean(busy)}
                onConfirm={() => void act('archive', { op: 'archive' }, 'App archived. You can restore it for 7 days.')}
              />
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
