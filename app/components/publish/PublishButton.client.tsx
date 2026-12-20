import { useStore } from '@nanostores/react';
import { Content as PopoverPanel, Portal, Root as PopoverRoot, Trigger } from '@radix-ui/react-popover';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { OwnHostingPanel, saveLatestFiles } from './OwnHostingPanel.client';
import { CodeExportStatus, StackLine } from './StackParts';
import { buildForPublish } from './build.client';
import { publishProblem, readableReason, type PublishProblem } from './publish-problem';
import { backendSync, useBackendSync, useManifestSync } from './useBackendSync';
import { infraRequest, useInfra } from './useInfra';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import { chatId, description } from '~/lib/persistence/history/useChatHistory';
import { streamingState } from '~/lib/stores/conversation/streaming';
import { workbenchStore as workbench } from '~/lib/stores/workspace/workbench';
import { publishPanelState } from '~/lib/team/hosting';
import { publishMode } from '~/lib/team/infra';
import { fixPrompt, type SecurityReport } from '~/lib/team/security-scan';
import { classNames as cx } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

/*
 * Team mode publishing: build in the browser, upload a release, get a Dev link;
 * promote that exact release to Prod; roll either environment back.
 *
 * When the workspace has Railway and GitHub connected, Publish instead gives
 * the app its own hosting (OwnHostingPanel); the shared app host stays
 * available below as an instant preview link. Without those keys nothing
 * changes.
 */

type AppEnv = 'dev' | 'prod';

interface Release {
  id: string;
  number: number;
  note: string | null;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
  createdBy: string | null;
}

interface AppState {
  app: { id: string; slug: string; name: string } | null;
  envs: Partial<Record<AppEnv, { releaseId: string; number: number; updatedAt: string; url: string | null }>>;
  releases: Release[];
  canManageProd: boolean;
  hostConfigured: boolean;
  devSecurity: SecurityReport | null;
  isAdmin: boolean;
}

/** Sends a prompt to the chat (BaseChat listens for this event). */
function sendToStudio(prompt: string) {
  document.dispatchEvent(new CustomEvent('studio:send-prompt', { detail: prompt }));
}

const DEEP_REVIEW_PROMPT = [
  'Do a security review of this whole project before it goes to Prod. Check:',
  '- secrets or keys in client code, .env files, or anything the browser downloads;',
  '- sign-in and roles: every screen and action that needs a signed-in user or a role really checks it, also on the backend rules (studio.backend.json);',
  "- data access: users can only read and change what they should; no record ids that let one user reach another user's data;",
  '- user input: validation, no HTML injection (dangerouslySetInnerHTML, innerHTML), safe links and redirects;',
  '- third-party scripts and packages that are not needed.',
  'List each problem with its severity and file, then fix the critical and high ones and tell me what you changed.',
].join('\n');

function SecurityPanel({
  report,
  canEdit,
  isAdmin,
  override,
  setOverride,
  close,
}: {
  report: SecurityReport;
  canEdit: boolean;
  isAdmin: boolean;
  override: boolean;
  setOverride: (value: boolean) => void;
  close: () => void;
}) {
  const [expanded, setExpanded] = useState(report.critical > 0);
  const blocked = report.critical > 0;

  return (
    <div
      className={cx(
        'mt-3 rounded-[12px] px-3 py-2 text-[12px]',
        blocked ? 'bg-red-500/10' : 'bg-devr-elements-background-depth-2',
      )}
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2 bg-transparent text-left"
      >
        <span
          className={
            blocked
              ? 'i-ph:shield-warning text-red-500'
              : report.warning
                ? 'i-ph:shield-check text-amber-500'
                : 'i-ph:shield-check text-green-600'
          }
        />
        <span className="flex-1 font-medium text-devr-elements-textPrimary">
          {blocked
            ? `Security check: ${report.critical} critical, blocks Prod`
            : report.warning
              ? `Security check passed with ${report.warning} warning${report.warning === 1 ? '' : 's'}`
              : 'Security check passed'}
        </span>
        <span className={expanded ? 'i-ph:caret-down' : 'i-ph:caret-right'} />
      </button>
      {expanded ? (
        <div className="mt-2 space-y-1.5">
          {report.findings.length === 0 ? (
            <p className="text-devr-elements-textTertiary">
              No secrets found in {report.scannedFiles} published files, and the backend rules are not open to anonymous
              changes.
            </p>
          ) : (
            <ul className="max-h-40 space-y-1 overflow-y-auto">
              {report.findings.map((finding, index) => (
                <li key={index} className="flex gap-1.5">
                  <span
                    className={cx(
                      'mt-[3px] h-1.5 w-1.5 shrink-0 rounded-full',
                      finding.severity === 'critical' ? 'bg-red-500' : 'bg-amber-500',
                    )}
                  />
                  <span className="min-w-0 text-devr-elements-textSecondary">
                    {finding.title}
                    {finding.file ? (
                      <span className="block truncate text-[11px] text-devr-elements-textTertiary">
                        {finding.file}
                        {finding.line ? `:${finding.line}` : ''}
                        {finding.excerpt ? ` · ${finding.excerpt}` : ''}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {canEdit ? (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {report.findings.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    sendToStudio(fixPrompt(report));
                    close();
                  }}
                  className="rounded-full bg-accent-500 px-3 py-1 text-[11.5px] font-medium text-onaccent hover:bg-accent-600"
                >
                  Ask Devr to fix
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  sendToStudio(DEEP_REVIEW_PROMPT);
                  close();
                }}
                className="rounded-full border border-devr-elements-borderColor bg-transparent px-3 py-1 text-[11.5px] text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-3"
              >
                Deep review with AI
              </button>
            </div>
          ) : null}
          {blocked && isAdmin ? (
            <label className="flex items-center gap-2 pt-1 text-[11.5px] text-red-700 dark:text-red-300">
              <input type="checkbox" checked={override} onChange={(event) => setOverride(event.target.checked)} />
              Promote anyway (admin override, recorded in the audit log)
            </label>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ago(value: string) {
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60_000);

  if (minutes < 1) {
    return 'just now';
  }

  if (minutes < 60) {
    return `${minutes} min ago`;
  }

  const hours = Math.round(minutes / 60);

  return hours < 24 ? `${hours} h ago` : new Date(value).toLocaleDateString();
}

function size(bytes: number) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const JSON_BODY = { 'content-type': 'application/json' };

async function call(body: Record<string, unknown>): Promise<AppState> {
  const response = await fetch('/api/apps', { method: 'POST', headers: JSON_BODY, body: JSON.stringify(body) });

  const data = (await response.json().catch(() => ({}))) as AppState & { error?: string };

  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }

  return data;
}

function EnvRow({ label, env, state }: { label: string; env: AppEnv; state: AppState }) {
  const current = state.envs[env];
  const [justCopied, setJustCopied] = useState(false);

  return (
    <div className="flex items-center gap-3 py-2.5">
      <span
        className={cx(
          'inline-flex h-6 min-w-11 items-center justify-center rounded-full px-2 text-[11px] font-semibold',
          env === 'prod'
            ? 'bg-green-500/12 text-green-700 dark:text-green-400'
            : 'bg-accent-500/12 text-accent-700 dark:text-accent-300',
        )}
      >
        {label}
      </span>
      <div className="flex-1 min-w-0">
        {current?.url ? (
          <a
            href={current.url}
            target="_blank"
            rel="noreferrer"
            className="block truncate text-[13px] font-medium text-devr-elements-textPrimary hover:text-accent-600 dark:hover:text-accent-400"
          >
            {current.url.replace(/^https?:\/\//, '')}
          </a>
        ) : (
          <span className="block text-[13px] text-devr-elements-textTertiary">
            {env === 'prod' ? 'Not live yet' : 'Not published yet'}
          </span>
        )}
        {current ? (
          <span className="block text-[11.5px] text-devr-elements-textTertiary">
            Release #{current.number} · {ago(current.updatedAt)}
          </span>
        ) : null}
      </div>
      {current?.url ? (
        <button
          type="button"
          title="Copy link"
          onClick={() => {
            void navigator.clipboard.writeText(current.url!).then(() => {
              setJustCopied(true);
              setTimeout(setJustCopied, 1500, false);
            });
          }}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-transparent text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-2"
        >
          <span className={justCopied ? 'i-ph:check text-green-500' : 'i-ph:copy'} />
        </button>
      ) : null}
    </div>
  );
}

export function PublishButton() {
  useBackendSync();
  useManifestSync();

  const backend = useStore(backendSync);
  const projectId = useStore(chatId);
  const projectName = useStore(description);
  const replying = useStore(streamingState);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<AppState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<PublishProblem | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [override, setOverride] = useState(false);
  const [showShared, setShowShared] = useState(false);
  const canEdit = useCanEdit();
  const cloud = useTeamDefaults()?.platformKeysOnly === true;
  const infra = useInfra(projectId, open);

  // Where to publish is an editor's choice; someone who may only view sees the hosting once it exists.
  const ownHosting = publishMode(infra.view) === 'own' && (canEdit || Boolean(infra.view?.infra));
  const hosting = infra.view?.hosting ?? null;
  const blocked = Boolean(hosting?.issues.some((issue) => issue.level === 'error'));

  // Ask mode: nothing publishes until the recommendation (or another option) is accepted.
  const asking = hosting && canEdit ? publishPanelState(hosting) === 'ask' : false;
  const codeToGithub = hosting?.stack.code === 'github' && !ownHosting;

  const refresh = useCallback(async () => {
    if (!projectId) {
      return;
    }

    const response = await fetch(`/api/apps?project=${encodeURIComponent(projectId)}`);
    const data = (await response.json().catch(() => null)) as (AppState & { error?: string }) | null;

    if (response.ok && data) {
      setState(data);
    } else if (response.status !== 404) {
      setError({ message: readableReason(data?.error, 'Could not load where this app is published. Try again.') });
    }
  }, [projectId]);

  useEffect(() => {
    setState(null);
    setError(null);

    if (projectId) {
      void refresh();
    }
  }, [projectId, refresh]);

  useEffect(() => {
    if (open) {
      void refresh();
    }
  }, [open, refresh]);

  // Someone who may only view sees where the app is published; until it is, there is nothing here for them.
  const published = Boolean(state?.envs.dev || state?.envs.prod || infra.view?.infra);

  if (!projectId || (!canEdit && !published)) {
    return null;
  }

  const title = canEdit ? 'Publish' : 'Published app';

  const run = async (label: string, task: () => Promise<AppState>, fallback = 'Could not publish. Try again.') => {
    setBusy(label);
    setError(null);

    try {
      setState(await task());
    } catch (cause) {
      setError(publishProblem(cause, fallback));
    } finally {
      setBusy(null);
    }
  };

  const publish = () =>
    run('Building…', async () => {
      const result = await buildForPublish((step) => setBusy(step));
      setBusy(`Uploading ${size(result.totalBytes)}…`);

      const next = await call({ op: 'publish', project: projectId, files: result.files, note: projectName || null });

      if (codeToGithub) {
        // The code slot: after the app host has the new version, save the same files to GitHub.
        setBusy('Saving the code to GitHub…');

        try {
          await saveLatestFiles(projectId);
          infra.setView(await infraRequest({ op: 'publish', project: projectId, note: projectName || null }));
          toast.success('Published. The code is being saved to GitHub.');
        } catch (cause) {
          toast.error(userMessage(cause, 'The app is published, but the code wasn’t saved to GitHub.'));
        }
      }

      return next;
    });

  const dev = state?.envs.dev;
  const prod = state?.envs.prod;
  const securityBlocked = Boolean(state?.devSecurity?.critical) && !override;
  const prodIsBehind = Boolean(dev && dev.releaseId !== prod?.releaseId);

  return (
    <PopoverRoot open={open} onOpenChange={setOpen}>
      <Trigger asChild>
        <button
          type="button"
          className="relative inline-flex items-center gap-1.5 h-8 rounded-full bg-accent-500 px-3.5 text-[13px] font-medium text-onaccent shadow-[0_1px_2px_rgba(0,0,0,0.12)] hover:bg-accent-600 transition-colors"
        >
          <span className="i-ph:globe-hemisphere-west text-base" />
          {title}
          {prod || infra.view?.infra?.status === 'live' ? (
            <span
              title="Live"
              className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-green-500 ring-2 ring-devr-elements-background-depth-1"
            />
          ) : null}
        </button>
      </Trigger>
      <Portal>
        <PopoverPanel
          align="end"
          sideOffset={8}
          className="z-max w-[380px] rounded-[18px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-4 shadow-[var(--studio-shadow-lg)]"
        >
          <div className="mb-1 flex items-center justify-between">
            <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-devr-elements-textPrimary">{title}</h3>
            {state?.app ? (
              <span className="text-[11.5px] text-devr-elements-textTertiary">/{state.app.slug}</span>
            ) : null}
          </div>
          {canEdit && hosting && infra.view ? (
            <StackLine
              projectId={projectId}
              hosting={hosting}
              live={Boolean(infra.view.infra)}
              onChange={infra.setView}
            />
          ) : null}
          {asking ? null : ownHosting && infra.view ? (
            <>
              <OwnHostingPanel
                projectId={projectId}
                projectName={projectName}
                view={infra.view}
                onChange={infra.setView}
                slug={state?.app?.slug ?? null}
                isStreaming={replying}
              />
              <button
                type="button"
                aria-expanded={showShared}
                onClick={() => setShowShared((value) => !value)}
                className="mt-3 inline-flex items-center gap-1 bg-transparent text-[12px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
              >
                <span className={showShared ? 'i-ph:caret-down' : 'i-ph:caret-right'} aria-hidden="true" />
                Instant preview link (shared host)
              </button>
            </>
          ) : null}

          {asking || (ownHosting && !showShared) ? null : (
            <div className={ownHosting ? 'mt-2' : undefined}>
              {canEdit ? (
                <p className="mb-2 text-[12.5px] text-devr-elements-textSecondary">
                  Publish to Dev to test with a shareable link. Promote to Prod ships that exact release to customers;
                  Prod’s data is backed up first.
                </p>
              ) : null}

              {canEdit && state && !state.hostConfigured ? (
                <p className="mb-2 rounded-[10px] bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
                  {cloud
                    ? 'Links to your app can’t be shown right now. Your releases are still saved.'
                    : 'The app host address (APP_HOST_DOMAIN or APP_HOST_URL) is not set yet, so links can’t be shown. Releases still save.'}
                </p>
              ) : null}

              {state ? (
                <div className="divide-y divide-devr-elements-borderColor border-y border-devr-elements-borderColor">
                  <EnvRow label="Dev" env="dev" state={state} />
                  <EnvRow label="Prod" env="prod" state={state} />
                </div>
              ) : null}

              {backend.status !== 'none' ? (
                <div className="mt-3 flex items-start gap-2 rounded-[12px] bg-devr-elements-background-depth-2 px-3 py-2 text-[12px]">
                  <span
                    className={cx(
                      'mt-0.5',
                      backend.status === 'error'
                        ? 'i-ph:warning-circle text-red-500'
                        : backend.status === 'syncing'
                          ? 'i-svg-spinners:90-ring-with-bg text-devr-elements-textTertiary'
                          : 'i-ph:database text-green-600',
                    )}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-devr-elements-textPrimary font-medium">
                      {backend.status === 'error'
                        ? 'Your app’s data setup needs a fix'
                        : 'Built-in backend: users, roles and data'}
                    </p>
                    <p className="text-devr-elements-textTertiary">
                      {backend.status === 'error'
                        ? 'The latest rules for its users, roles and data could not be saved. Ask Devr in the chat to fix them.'
                        : 'Dev uses the latest rules right away. Prod gets them when you promote.'}
                    </p>
                    {state?.app ? (
                      <a
                        href={`/apps/${state.app.slug}`}
                        className="mt-1 inline-block font-medium text-accent-600 dark:text-accent-400"
                      >
                        Manage users & data →
                      </a>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {codeToGithub && hosting?.github ? (
                <div className="mt-3 rounded-[12px] bg-devr-elements-background-depth-2 px-3 py-2">
                  <CodeExportStatus summary={hosting.github} />
                </div>
              ) : null}

              {state?.devSecurity && dev ? (
                <SecurityPanel
                  key={dev.releaseId}
                  report={state.devSecurity}
                  canEdit={canEdit}
                  isAdmin={state.isAdmin}
                  override={override}
                  setOverride={setOverride}
                  close={() => setOpen(false)}
                />
              ) : null}

              {error ? (
                <div className="mt-3 rounded-[12px] bg-red-500/10 px-3 py-2.5 text-[12.5px] text-red-700 dark:text-red-300">
                  <p className="font-medium">{error.message}</p>
                  {error.fixable ? (
                    <button
                      type="button"
                      className="mt-2 rounded-full bg-red-500/15 px-3 py-1 text-[12px] font-medium hover:bg-red-500/25"
                      onClick={() => {
                        workbench.actionAlert.set({
                          type: 'error',
                          title: 'Publishing stopped',
                          description: 'Your app could not be put together for publishing.',
                          content: `npm run build failed while publishing.\n\n${(error.output ?? '').slice(-4000)}`,
                          source: 'terminal',
                        });
                        setOpen(false);
                      }}
                    >
                      Ask Devr to fix it
                    </button>
                  ) : null}
                  {error.output ? (
                    <details className="mt-2 text-[11px]">
                      <summary className="cursor-pointer opacity-80">Technical details</summary>
                      <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap opacity-80">
                        {error.output.slice(-1500)}
                      </pre>
                    </details>
                  ) : null}
                </div>
              ) : null}

              {canEdit ? (
                <div className="mt-3 flex gap-2 items-center">
                  <button
                    type="button"
                    disabled={Boolean(busy) || replying || (blocked && !ownHosting)}
                    onClick={() => void publish()}
                    title={
                      replying
                        ? 'Wait for the current reply to finish'
                        : blocked && !ownHosting
                          ? 'Fix the problem shown above first'
                          : undefined
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1.5 h-9 rounded-[10px] bg-accent-500 px-3 text-[13px] font-medium text-onaccent hover:bg-accent-600 disabled:opacity-60"
                  >
                    {busy ? (
                      <span className="i-svg-spinners:90-ring-with-bg text-sm" />
                    ) : (
                      <span className="i-ph:rocket-launch" />
                    )}
                    {busy ?? (dev ? 'Publish new Dev release' : 'Publish to Dev')}
                  </button>
                  {state?.canManageProd && prodIsBehind ? (
                    <button
                      type="button"
                      disabled={Boolean(busy) || securityBlocked}
                      title={securityBlocked ? 'Fix the critical security problems first' : undefined}
                      onClick={() =>
                        void run(
                          'Promoting…',
                          async () => {
                            const next = await call({ op: 'promote', project: projectId, overrideSecurity: override });
                            setOverride(false);

                            return next;
                          },
                          'Could not promote to Prod. Try again.',
                        )
                      }
                      className="inline-flex items-center justify-center gap-1.5 h-9 rounded-[10px] border border-green-600/40 bg-green-500/10 px-3 text-[13px] font-medium text-green-700 hover:bg-green-500/20 dark:text-green-400 disabled:opacity-60"
                    >
                      <span className="i-ph:arrow-fat-line-up" />
                      Promote #{dev!.number}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {state && state.releases.length > 0 ? (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => setShowHistory((value) => !value)}
                    className="inline-flex items-center gap-1 bg-transparent text-[12px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
                  >
                    <span className={showHistory ? 'i-ph:caret-down' : 'i-ph:caret-right'} />
                    Release history ({state.releases.length})
                  </button>
                  {showHistory ? (
                    <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto">
                      {state.releases.map((release) => {
                        const onDev = dev?.releaseId === release.id;
                        const onProd = prod?.releaseId === release.id;

                        return (
                          <li
                            key={release.id}
                            className="flex items-center gap-2 rounded-[10px] px-2 py-1.5 hover:bg-devr-elements-background-depth-2"
                          >
                            <span className="w-8 text-[12px] font-semibold text-devr-elements-textPrimary">
                              #{release.number}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-[11.5px] text-devr-elements-textTertiary">
                              {[release.createdBy, ago(release.createdAt), size(release.totalBytes)]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                            {onDev ? <span className="text-[10.5px] font-semibold text-accent-600">DEV</span> : null}
                            {onProd ? <span className="text-[10.5px] font-semibold text-green-600">PROD</span> : null}
                            {!onDev && canEdit ? (
                              <button
                                type="button"
                                disabled={Boolean(busy)}
                                onClick={() =>
                                  void run(
                                    'Rolling back…',
                                    () =>
                                      call({ op: 'rollback', project: projectId, env: 'dev', releaseId: release.id }),
                                    'Could not go back to that release. Try again.',
                                  )
                                }
                                className="rounded-full bg-transparent px-2 py-0.5 text-[11px] text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-3"
                              >
                                Use on Dev
                              </button>
                            ) : null}
                            {!onProd && state.canManageProd ? (
                              <button
                                type="button"
                                disabled={Boolean(busy)}
                                onClick={() =>
                                  void run(
                                    'Rolling back…',
                                    () =>
                                      call({
                                        op: 'rollback',
                                        project: projectId,
                                        env: 'prod',
                                        releaseId: release.id,
                                        overrideSecurity: override,
                                      }),
                                    'Could not go back to that release. Try again.',
                                  )
                                }
                                className="rounded-full bg-transparent px-2 py-0.5 text-[11px] text-devr-elements-textSecondary hover:bg-devr-elements-background-depth-3"
                              >
                                Use on Prod
                              </button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </PopoverPanel>
      </Portal>
    </PopoverRoot>
  );
}
