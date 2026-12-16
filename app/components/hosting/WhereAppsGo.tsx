import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { toast as notify } from 'react-toastify';
import { GithubCodeForm } from './GithubCodeForm';
import { StackLogos } from './StackLogos';
import { focusRing, primaryButton, secondaryButton, StatusPill } from '~/components/settings/ui';
import { KeyField, MissingSecretKeyNotice } from '~/components/setup/WorkspaceKeyCard';
import * as Modal from '~/components/ui/Dialog';
import { ServiceLogo } from '~/components/ui/ServiceLogo';
import {
  checkStack,
  CONNECTIONS,
  PRESETS,
  presetFor,
  PROVIDERS,
  SLOT_LABELS,
  SLOTS,
  type ConnectionInfo,
  type FieldErrors,
  type GithubCodeConfig,
  type HostingSettingsView,
  type Slot,
  type Stack,
  type StackIssue,
  type TestConnectionResult,
  type WorkspaceChoice,
} from '~/lib/team/hosting';
import { recommendStack, SAMPLE_APPS, type ConnectionsState } from '~/lib/team/stack-advice';
import { serviceForKey } from '~/lib/team/workspace-keys';
import { classNames as cx } from '~/utils/classNames';

/*
 * "Where your apps go" (admins): how stacks are chosen (Pick for me, the
 * default, in Auto or Ask mode; or a fixed default stack from a preset or slot
 * by slot), and the connections they need, each with a guided
 * setup and a Test connection button. Used in Settings and in first-run setup.
 * Keys are saved through /api/workspace-keys and never come back here.
 */

const ENDPOINT = '/api/hosting';

/* Posts one hosting change; a body that is not JSON reads as an empty object. */
async function post<T>(change: Record<string, unknown>): Promise<{ status: number; data: T }> {
  const reply = await fetch(ENDPOINT, {
    method: 'POST',
    body: JSON.stringify(change),
    headers: { 'content-type': 'application/json' },
  });

  const data = (await reply.json().catch(() => ({}))) as T;

  return { status: reply.status, data };
}

type SaveAnswer =
  { ok: true; view: HostingSettingsView } | { ok: false; message?: string; error?: string; errors?: FieldErrors };

function connectionLabels(ids: string[]): string {
  return ids.map((id) => CONNECTIONS.find((item) => item.id === id)?.label ?? id).join(' and ');
}

/* ---------- issues ---------- */

export function IssueList({ issues }: { issues: StackIssue[] }) {
  if (issues.length === 0) {
    return null;
  }

  return (
    <ul className="space-y-1.5" aria-label="Things to know about this choice">
      {issues.map((issue, index) => (
        <li
          key={index}
          className={cx(
            'flex gap-2 rounded-[10px] px-3 py-2 text-[12.5px] leading-relaxed',
            issue.level === 'error' && 'bg-red-500/10 text-red-700 dark:text-red-300',
            issue.level === 'warning' && 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
            issue.level === 'info' && 'bg-devr-elements-background-depth-2 text-devr-elements-textSecondary',
          )}
        >
          <span
            aria-hidden="true"
            className={cx(
              'mt-0.5 shrink-0',
              issue.level === 'error' ? 'i-ph:x-circle' : issue.level === 'warning' ? 'i-ph:warning' : 'i-ph:info',
            )}
          />
          <span>
            <span className="sr-only">
              {issue.level === 'error' ? 'Problem: ' : issue.level === 'warning' ? 'Note: ' : ''}
            </span>
            {issue.message}
          </span>
        </li>
      ))}
    </ul>
  );
}

/* ---------- slot picker ---------- */

export function SlotPicker({
  slot,
  value,
  ready,
  onChange,
  onSetUp,
  disabled,
  dense = false,
}: {
  slot: Slot;
  value: string;
  ready: string[];
  onChange: (id: string) => void;
  onSetUp?: (connection: string) => void;
  disabled?: boolean;
  dense?: boolean;
}) {
  const labelId = useId();
  const info = SLOT_LABELS[slot];
  const options = PROVIDERS.filter((item) => item.slot === slot);

  return (
    <div
      className={cx('border-b border-devr-elements-borderColor last:border-b-0', dense ? 'px-3.5 py-3' : 'px-5 py-4')}
    >
      <div id={labelId} className="mb-2 flex items-center gap-2">
        <span aria-hidden="true" className={cx(info.icon, 'text-[16px] text-devr-elements-textSecondary')} />
        <span className="text-[14px] font-medium text-devr-elements-textPrimary">{info.label}</span>
        <span className="text-[12.5px] text-devr-elements-textTertiary">· {info.question}</span>
      </div>
      <div role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap gap-1.5">
        {options.map((option) => {
          const selected = option.id === value;
          const usable = !option.comingSoon && ready.includes(option.id);

          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled || (!usable && !selected)}
              title={
                option.comingSoon
                  ? 'Coming soon'
                  : usable
                    ? option.summary
                    : `Connect ${connectionLabels(option.needs)} first`
              }
              onClick={() => onChange(option.id)}
              className={cx(
                'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] transition-colors',
                focusRing,
                selected
                  ? 'border-accent-500 bg-accent-500/10 font-medium text-accent-700 dark:text-accent-300'
                  : 'border-devr-elements-borderColor bg-devr-elements-background-depth-1 text-devr-elements-textPrimary hover:bg-devr-elements-background-depth-2',
                !usable && !selected && 'cursor-not-allowed opacity-55 hover:bg-devr-elements-background-depth-1',
              )}
            >
              {option.id === 'none' || option.id === 'devr' ? (
                <span aria-hidden="true" className={option.icon} />
              ) : (
                <ServiceLogo id={option.id} name={option.label} size="xs" />
              )}
              {option.label}
              {option.comingSoon ? (
                <span className="rounded-full bg-devr-elements-background-depth-3 px-1.5 text-[10.5px] font-medium text-devr-elements-textTertiary">
                  Soon
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {onSetUp
        ? options
            .filter((option) => !option.comingSoon && !ready.includes(option.id) && option.needs.length > 0)
            .slice(0, 1)
            .map((option) => (
              <p key={option.id} className="mt-2 text-[12px] text-devr-elements-textTertiary">
                {option.label} needs {connectionLabels(option.needs)}.{' '}
                <button
                  type="button"
                  onClick={() => onSetUp(option.needs.find((need) => need !== 'github') ?? option.needs[0])}
                  className={cx(
                    'bg-transparent font-medium text-accent-600 underline underline-offset-2 dark:text-accent-400',
                    focusRing,
                  )}
                >
                  Set it up
                </button>
              </p>
            ))
        : null}
    </div>
  );
}

/* ---------- connection guide ---------- */

function TestResult({ result }: { result: TestConnectionResult }) {
  return (
    <div
      className={cx(
        'rounded-[12px] px-3.5 py-3 text-[13px]',
        result.ok
          ? 'bg-green-500/10 text-green-800 dark:text-green-300'
          : 'bg-red-500/10 text-red-700 dark:text-red-300',
      )}
    >
      <p className="font-medium">{result.message}</p>
      {result.checks.length > 1 ? (
        <ul className="mt-1.5 space-y-1">
          {result.checks.map((check) => (
            <li key={check.label} className="flex gap-1.5 text-[12.5px]">
              <span
                aria-hidden="true"
                className={cx('mt-0.5 shrink-0', check.ok ? 'i-ph:check-circle' : 'i-ph:x-circle')}
              />
              <span>
                <span className="sr-only">{check.ok ? 'Passed: ' : 'Failed: '}</span>
                {check.detail}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function ConnectionGuide({
  connection,
  view,
  onClose,
  onChanged,
}: {
  connection: ConnectionInfo;
  view: HostingSettingsView;
  onChanged: (view?: HostingSettingsView) => void;
  onClose(): void;
}) {
  const [github, setGithub] = useState<GithubCodeConfig>(view.github);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [testing, setTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [result, setResult] = useState<TestConnectionResult | null>(null);
  const isGithub = connection.id === 'github';

  const statusFor = (name: string) => ({ name, source: view.keys[name] ?? 'none', hint: '' });

  const saveGithub = async (): Promise<boolean> => {
    const { data } = await post<SaveAnswer>({ op: 'save', github });

    if (!data.ok) {
      setErrors(data.errors ?? {});
      notify.error(data.message ?? data.error ?? 'Could not save. Try again.');

      return false;
    }

    setErrors({});
    onChanged(data.view);

    return true;
  };

  const test = async () => {
    setTesting(true);
    setResult(null);

    try {
      const { data } = await post<TestConnectionResult & { error?: string }>({
        op: 'test',
        connection: connection.id,
        ...(isGithub ? { github } : {}),
      });
      setResult(data.message ? data : { ok: false, message: data.error ?? 'Could not test. Try again.', checks: [] });
    } catch {
      setResult({ ok: false, message: 'Couldn’t reach Devr. Check your connection and try again.', checks: [] });
    } finally {
      setTesting(false);
    }
  };

  // With Pick for me, a new connection is used automatically wherever it fits: nothing to make the default.
  const picking = view.choice.strategy === 'pick';

  const makeDefault = async () => {
    if (picking) {
      if (isGithub && !(await saveGithub())) {
        return;
      }

      notify.success(`Connected. Pick for me now uses ${connection.label} where it fits.`);
      onChanged();
      onClose();

      return;
    }

    setIsSaving(true);

    try {
      if (isGithub && !(await saveGithub())) {
        return;
      }

      const stack: Stack =
        connection.id === 'railway'
          ? { ...PRESETS.find((preset) => preset.id === 'railway')!.stack }
          : { ...view.stack, code: 'github' };

      const { data } = await post<SaveAnswer>({ op: 'save', stack });

      if (!data.ok) {
        notify.error(data.message ?? data.error ?? 'Could not save. Try again.');
        return;
      }

      onChanged(data.view);
      notify.success(
        connection.id === 'railway'
          ? 'New apps now run on Railway, with code on GitHub.'
          : 'Every publish now also saves the code to GitHub.',
      );
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal.DialogRoot open onOpenChange={(open) => !open && onClose()}>
      <Modal.Dialog
        onClose={onClose}
        className="max-h-[90vh] w-[min(600px,calc(100vw-2rem))] overflow-y-auto !rounded-[20px] !bg-devr-elements-background-depth-1 p-6"
      >
        <div className="flex items-center gap-2.5 pr-8">
          <ServiceLogo id={connection.id} name={connection.label} size="md" />
          <Modal.DialogTitle>Set up {connection.label}</Modal.DialogTitle>
        </div>
        <Modal.DialogDescription>{connection.summary}</Modal.DialogDescription>

        {view.canSave ? null : (
          <div className="mt-4 block">
            <MissingSecretKeyNotice />
          </div>
        )}

        <ol className="mt-5 space-y-5">
          {connection.steps.map((step, index) => (
            <li key={step.title} className="flex gap-3">
              <span
                aria-hidden="true"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-500 text-[12px] font-semibold text-onaccent"
              >
                {index + 1}
              </span>
              <div className="flex-1 min-w-0">
                <h3 className="text-[14px] font-semibold text-devr-elements-textPrimary">
                  <span className="sr-only">Step {index + 1}: </span>
                  {step.title}
                </h3>
                <p className="mt-0.5 text-[13px] leading-relaxed text-devr-elements-textSecondary">{step.body}</p>
                {step.link ? (
                  <a
                    href={step.link.href}
                    target="_blank"
                    rel="noreferrer noopener"
                    className={cx(
                      'mt-1.5 inline-flex items-center gap-1 rounded text-[13px] font-medium text-accent-600 underline underline-offset-2 dark:text-accent-400',
                      focusRing,
                    )}
                  >
                    {step.link.label}
                    <span aria-hidden="true" className="i-ph:arrow-square-out" />
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                ) : null}
                {step.checklist ? (
                  <ul className="mt-2 space-y-1">
                    {step.checklist.map((item) => (
                      <li key={item} className="flex gap-1.5 text-[12.5px] text-devr-elements-textSecondary">
                        <span
                          aria-hidden="true"
                          className="i-ph:check mt-0.5 shrink-0 text-green-600 dark:text-green-400"
                        />
                        {item}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {step.keys?.length ? (
                  <div className="mt-3 divide-y divide-devr-elements-borderColor rounded-[12px] border border-devr-elements-borderColor px-3.5 py-3">
                    {step.keys.map((name) => {
                      const field = serviceForKey(name)?.fields.find((item) => item.name === name);

                      return field ? (
                        <KeyField
                          key={name}
                          field={field}
                          status={statusFor(name)}
                          testable={false}
                          canSave={view.canSave}
                          onChanged={() => onChanged()}
                        />
                      ) : null;
                    })}
                  </div>
                ) : null}
                {step.codeSettings ? (
                  <div className="mt-3">
                    <GithubCodeForm value={github} errors={errors} onChange={setGithub} />
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ol>

        <div className="mt-6 space-y-3 border-t border-devr-elements-borderColor pt-5">
          <p className="text-[12.5px] text-devr-elements-textSecondary">
            Test connection checks the saved {connection.id === 'railway' ? 'token and workspace' : 'token'}
            {isGithub ? ' and where the code goes' : ''}. It only reads; nothing is created.
          </p>
          <div aria-live="polite">{result ? <TestResult result={result} /> : null}</div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {isGithub ? (
              <button
                type="button"
                className={secondaryButton}
                disabled={isSaving}
                onClick={() =>
                  void saveGithub().then((ok) => {
                    if (ok) {
                      notify.success('Saved where the code goes.');
                    }
                  })
                }
              >
                Save settings
              </button>
            ) : null}
            <button type="button" className={secondaryButton} disabled={testing} onClick={() => void test()}>
              {testing ? (
                <>
                  <span aria-hidden="true" className="i-svg-spinners:90-ring-with-bg" /> Testing…
                </>
              ) : (
                'Test connection'
              )}
            </button>
            <button
              type="button"
              className={primaryButton}
              disabled={!result?.ok || isSaving || (view.locked && !picking)}
              title={
                view.locked && !picking
                  ? 'The server’s settings choose the default.'
                  : result?.ok
                    ? undefined
                    : 'Test the connection first'
              }
              onClick={() => void makeDefault()}
            >
              {isSaving ? 'Saving…' : picking ? 'Done' : 'Make this the default'}
            </button>
          </div>
        </div>
      </Modal.Dialog>
    </Modal.DialogRoot>
  );
}

/* ---------- the whole page ---------- */

export function useHostingSettings() {
  const [view, setView] = useState<HostingSettingsView | null>(null);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);

  const fetchSettings = useCallback(async () => {
    let reply: Response;

    try {
      reply = await fetch(ENDPOINT);
    } catch {
      setLoadProblem('Could not load these settings. Check your connection.');
      return;
    }

    const payload = (await reply.json().catch(() => ({}))) as HostingSettingsView & { error?: string };

    if (!reply.ok) {
      setLoadProblem(payload.error ?? 'Could not load these settings.');
      return;
    }

    setView(payload);
    setLoadProblem(null);
  }, []);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  return { view, setView, error: loadProblem, reload: fetchSettings };
}

/** One radio card: a dot, a title with badges, and a line of explanation. */
function ChoiceCard({
  selected,
  disabled,
  onSelect,
  title,
  badges,
  children,
}: {
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
  title: string;
  badges?: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cx(
        'flex w-full items-start gap-3 rounded-[14px] border p-4 text-left transition-colors disabled:cursor-not-allowed',
        focusRing,
        selected
          ? 'border-accent-500 bg-accent-500/[0.06]'
          : 'border-devr-elements-borderColor bg-devr-elements-background-depth-1 hover:bg-devr-elements-background-depth-2',
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2',
          selected ? 'border-accent-500' : 'border-devr-elements-borderColor',
        )}
      >
        {selected ? <span className="h-2 w-2 rounded-full bg-accent-500" /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-devr-elements-textPrimary">{title}</span>
          {badges}
        </span>
        <span className="mt-0.5 block text-[13px] leading-relaxed text-devr-elements-textSecondary">{children}</span>
      </span>
    </button>
  );
}

const RecommendedBadge = () => (
  <span className="rounded-full bg-accent-500/10 px-2 py-0.5 text-[11px] font-medium text-accent-700 dark:text-accent-300">
    Recommended
  </span>
);

/** What Pick for me does with today's connections, for a few typical apps. */
function PickPreview({ view }: { view: HostingSettingsView }) {
  const connections: ConnectionsState = {
    connected: view.connections.filter((item) => item.connected).map((item) => item.id),
    githubCodeReady: view.githubCodeReady,
  };

  return (
    <div className="mt-3 rounded-[14px] bg-devr-elements-background-depth-2 px-4 py-3">
      <p className="text-[12.5px] font-medium text-devr-elements-textPrimary">With your connections today</p>
      <ul className="mt-1.5 space-y-1.5">
        {SAMPLE_APPS.map((sample) => {
          const advice = recommendStack(sample.needs, connections);

          return (
            <li key={sample.label} className="flex flex-wrap gap-x-1.5 text-[12.5px] text-devr-elements-textSecondary">
              <span>{sample.label}</span>
              <span aria-hidden="true">→</span>
              <span className="sr-only">go to</span>
              <span className="font-medium text-devr-elements-textPrimary">{advice.headline}</span>
              {advice.ready ? null : (
                <span className="text-amber-700 dark:text-amber-300">
                  {advice.comingSoon ? '(coming soon)' : `(connect ${connectionLabels(advice.needsSetup)} first)`}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function WhereAppsGo({ variant = 'settings' }: { variant?: 'settings' | 'setup' }) {
  const { view, setView, error, reload } = useHostingSettings();
  const [draft, setDraft] = useState<Stack | null>(null);
  const [choice, setChoice] = useState<WorkspaceChoice | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [guide, setGuide] = useState<ConnectionInfo | null>(null);
  const [custom, setCustom] = useState(false);
  const presetsId = useId();
  const modeId = useId();

  useEffect(() => {
    if (view && !draft) {
      setDraft(view.stack);
      setChoice(view.choice);
      setCustom(view.choice.strategy === 'fixed' && !presetFor(view.stack));
    }
  }, [view, draft]);

  if (error) {
    return (
      <p role="alert" className="rounded-[12px] bg-red-500/10 px-4 py-3 text-[13px] text-red-700 dark:text-red-300">
        {error}
      </p>
    );
  }

  if (!view || !draft || !choice) {
    return (
      <p role="status" className="py-6 text-[14px] text-devr-elements-textSecondary">
        Loading…
      </p>
    );
  }

  const picking = choice.strategy === 'pick';
  const selectedPreset = presetFor(draft);
  const issues = picking ? [] : checkStack(draft);
  const readyFor = (stack: Stack) => SLOTS.every((slot) => view.ready[slot].includes(stack[slot]));
  const openGuide = (id: string) => setGuide(CONNECTIONS.find((item) => item.id === id) ?? null);

  const dirty =
    choice.strategy !== view.choice.strategy ||
    (picking ? choice.mode !== view.choice.mode : SLOTS.some((slot) => draft[slot] !== view.stack[slot]));

  const save = async () => {
    setIsSaving(true);

    try {
      const { data } = await post<SaveAnswer>({
        op: 'save',
        choice,
        ...(picking ? {} : { stack: draft }),
      });

      if (data.ok) {
        setView(data.view);
        setDraft(data.view.stack);
        setChoice(data.view.choice);
        notify.success(
          picking
            ? data.view.choice.mode === 'ask'
              ? 'Saved. Publish shows Devr’s pick for each app, ready to accept.'
              : 'Saved. Devr picks where each app goes.'
            : 'Saved. New apps go here from now on.',
        );
      } else {
        notify.error(data.message ?? data.error ?? 'Could not save. Try again.');
      }
    } catch {
      notify.error('Couldn’t reach Devr. Try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const undo = () => {
    setDraft(view.stack);
    setChoice(view.choice);
    setCustom(view.choice.strategy === 'fixed' && !presetFor(view.stack));
  };

  const working = CONNECTIONS.filter((item) => !item.comingSoon);
  const soon = CONNECTIONS.filter((item) => item.comingSoon);

  return (
    <div className="flex flex-col gap-8">
      {view.locked ? (
        <p className="rounded-[12px] bg-amber-500/10 px-4 py-3 text-[13px] text-amber-800 dark:text-amber-300">
          The server’s settings choose where apps go (DEVR_STACK_PRESET), so the default can’t be changed here. You can
          still set up connections, and owners can choose per app.
        </p>
      ) : null}

      <section aria-labelledby={presetsId}>
        <h2 id={presetsId} className="mb-1 text-[15px] font-semibold text-devr-elements-textPrimary">
          {variant === 'setup' ? 'Where should apps go?' : 'How Devr chooses'}
        </h2>
        <p className="mb-3 text-[13px] text-devr-elements-textSecondary">
          You can change this any time, and each app’s owner can choose differently in its Publish panel.
        </p>
        <div role="radiogroup" aria-labelledby={presetsId} className="grid gap-2.5">
          <ChoiceCard
            selected={picking}
            disabled={view.locked}
            onSelect={() => {
              setChoice((current) => ({ ...current!, strategy: 'pick' }));
              setCustom(false);
            }}
            title="Pick for me"
            badges={<RecommendedBadge />}
          >
            Devr looks at each app (does it have its own server, a database, uploads, who uses it) and picks where it
            runs and where its data and files go, using what you’ve connected. Nothing to decide.
          </ChoiceCard>
          {PRESETS.map((preset) => (
            <ChoiceCard
              key={preset.id}
              selected={!picking && !custom && selectedPreset?.id === preset.id}
              disabled={view.locked}
              onSelect={() => {
                setDraft({ ...preset.stack });
                setChoice((current) => ({ ...current!, strategy: 'fixed' }));
                setCustom(false);
              }}
              title={preset.label}
              badges={
                <>
                  <StackLogos stack={preset.stack} />
                  {readyFor(preset.stack) ? null : <StatusPill tone="neutral">Needs setup</StatusPill>}
                </>
              }
            >
              {preset.summary}
            </ChoiceCard>
          ))}
        </div>

        <button
          type="button"
          aria-expanded={custom}
          disabled={view.locked}
          onClick={() => {
            setCustom((value) => !value);
            setChoice((current) => ({ ...current!, strategy: 'fixed' }));
          }}
          className={cx(
            'mt-3 inline-flex items-center gap-1 rounded bg-transparent text-[13px] font-medium text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
            focusRing,
          )}
        >
          <span aria-hidden="true" className={custom ? 'i-ph:caret-down' : 'i-ph:caret-right'} />
          Choose each part yourself
        </button>

        {custom && !picking ? (
          <div className="mt-3 overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1">
            {SLOTS.map((slot) => (
              <SlotPicker
                key={slot}
                slot={slot}
                value={draft[slot]}
                ready={view.ready[slot]}
                disabled={view.locked}
                onChange={(id) => setDraft((current) => ({ ...current!, [slot]: id }) as Stack)}
                onSetUp={openGuide}
              />
            ))}
          </div>
        ) : null}

        {picking ? (
          <>
            <fieldset className="mt-5">
              <legend id={modeId} className="mb-2 text-[13px] font-semibold text-devr-elements-textPrimary">
                When I publish
              </legend>
              <div role="radiogroup" aria-labelledby={modeId} className="grid gap-2 sm:grid-cols-2">
                <ChoiceCard
                  selected={choice.mode === 'auto'}
                  onSelect={() => setChoice((current) => ({ ...current!, mode: 'auto' }))}
                  title="Pick for me automatically"
                >
                  Publish goes straight to Devr’s pick. The Publish panel says what it picked and why.
                </ChoiceCard>
                <ChoiceCard
                  selected={choice.mode === 'ask'}
                  onSelect={() => setChoice((current) => ({ ...current!, mode: 'ask' }))}
                  title="Ask me, with a recommendation"
                >
                  The first time, Publish shows the pick and one or two other options. One click to accept.
                </ChoiceCard>
              </div>
            </fieldset>
            <PickPreview view={view} />
          </>
        ) : null}

        <div className="mt-3">
          <IssueList issues={issues} />
        </div>

        {!picking && !readyFor(draft) ? (
          <p className="mt-3 text-[12.5px] text-devr-elements-textSecondary">
            This choice needs a connection first. Set it up below, then save.
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={primaryButton}
            disabled={
              view.locked ||
              isSaving ||
              !dirty ||
              (!picking && (!readyFor(draft) || issues.some((issue) => issue.level === 'error')))
            }
            onClick={() => void save()}
          >
            {isSaving ? 'Saving…' : 'Save'}
          </button>
          {dirty ? (
            <button type="button" className={secondaryButton} onClick={undo}>
              Undo changes
            </button>
          ) : (
            <span className="text-[12.5px] text-devr-elements-textTertiary">
              {view.source === 'default' && view.choice.strategy === 'pick' ? 'Using Devr’s default.' : 'Saved.'}
            </span>
          )}
        </div>
      </section>

      <section aria-labelledby={`${presetsId}-connections`}>
        <h2 id={`${presetsId}-connections`} className="mb-1 text-[15px] font-semibold text-devr-elements-textPrimary">
          Connections
        </h2>
        <p className="mb-3 text-[13px] text-devr-elements-textSecondary">
          Accounts Devr can use for your apps. Keys are stored encrypted and never shown again.
        </p>
        <ul className="overflow-hidden rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1">
          {working.map((connection) => {
            const status = view.connections.find((item) => item.id === connection.id);

            return (
              <li
                key={connection.id}
                className="flex flex-wrap items-center gap-3 border-b border-devr-elements-borderColor px-5 py-4 last:border-b-0"
              >
                <ServiceLogo id={connection.id} name={connection.label} size="lg" />
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-medium text-devr-elements-textPrimary">{connection.label}</span>
                    {status?.connected ? (
                      <StatusPill tone="good">Connected</StatusPill>
                    ) : (
                      <StatusPill tone="neutral">Not set up</StatusPill>
                    )}
                  </div>
                  <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">{connection.summary}</p>
                </div>
                <button type="button" className={secondaryButton} onClick={() => setGuide(connection)}>
                  {status?.connected ? 'Manage' : 'Set up'}
                </button>
              </li>
            );
          })}
        </ul>

        <h3 className="mb-2 mt-5 text-[13px] font-medium text-devr-elements-textSecondary">Coming soon</h3>
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {soon.map((connection) => (
            <li
              key={connection.id}
              className="flex items-center gap-2.5 rounded-[12px] border border-dashed border-devr-elements-borderColor px-3.5 py-2.5"
            >
              <ServiceLogo
                id={connection.id}
                name={connection.label}

                size="md"
                className="opacity-70 grayscale-[35%]"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium text-devr-elements-textSecondary">
                  {connection.label}
                </span>
                <span className="block truncate text-[12px] text-devr-elements-textTertiary">{connection.summary}</span>
              </span>
              <span className="shrink-0 text-[11px] font-medium text-devr-elements-textTertiary">Coming soon</span>
            </li>
          ))}
        </ul>
      </section>

      {guide ? (
        <ConnectionGuide
          connection={guide}
          view={view}
          onClose={() => setGuide(null)}
          onChanged={(next) => {
            if (next) {
              setView(next);
              setDraft(next.stack);
              setChoice(next.choice);
            } else {
              void reload();
            }
          }}
        />
      ) : null}
    </div>
  );
}
