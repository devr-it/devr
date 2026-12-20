import { useEffect, useId, useRef, useState } from 'react';
import { useFetcher } from 'react-router';
import { toast } from 'react-toastify';
import { inputClass, secondaryButtonClass } from '~/components/team/TeamShell';
import { ServiceLogo } from '~/components/ui/ServiceLogo';
import type {
  WorkspaceKeyActionResult,
  WorkspaceKeyField,
  WorkspaceKeyService,
  WorkspaceKeyStatus,
} from '~/lib/team/workspace-keys';
import { classNames } from '~/utils/classNames';

/*
 * One service (Anthropic, Railway, ...) on the setup and Workspace keys pages.
 * Saving, removing and testing go to /api/workspace-keys; the page's loader
 * revalidates afterwards, so the status line updates on its own. The browser
 * only ever sees "saved, ends in 1a2b", never the key.
 */

const ENDPOINT = '/api/workspace-keys';

const smallPrimary =
  'inline-flex items-center justify-center h-9 rounded-full bg-accent-500 px-4 text-[13px] font-medium text-onaccent hover:bg-accent-600 transition-colors duration-200 disabled:opacity-50';

function StatusLine({ status }: { status?: WorkspaceKeyStatus }) {
  if (status?.source === 'environment') {
    return (
      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-green-700 dark:text-green-400">
        <span className="i-ph:check-circle-fill" aria-hidden="true" /> Set on the server
      </span>
    );
  }

  if (status?.source === 'saved') {
    return (
      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-green-700 dark:text-green-400">
        <span className="i-ph:check-circle-fill" aria-hidden="true" /> Saved
        {status.hint ? (
          <span className="text-devr-elements-textTertiary font-normal">· ends in {status.hint}</span>
        ) : null}
      </span>
    );
  }

  return <span className="text-[12px] text-devr-elements-textTertiary">Not set</span>;
}

function useResultToast(data: WorkspaceKeyActionResult | undefined, state: string) {
  const shown = useRef<WorkspaceKeyActionResult | undefined>(undefined);

  useEffect(() => {
    if (state !== 'idle' || !data || shown.current === data) {
      return;
    }

    shown.current = data;

    if (data.ok) {
      toast.success(data.message);
    } else {
      toast.error(data.message);
    }
  }, [data, state]);
}

export function KeyField({
  field,
  status,
  testable,
  canSave,
  onChanged,
}: {
  field: WorkspaceKeyField;
  status?: WorkspaceKeyStatus;
  testable: boolean;
  canSave: boolean;

  /** Called after a save or remove went through (for pages that load their own status). */
  onChanged?: () => void;
}) {
  const save = useFetcher<WorkspaceKeyActionResult>();
  const test = useFetcher<WorkspaceKeyActionResult>();
  const remove = useFetcher<WorkspaceKeyActionResult>();
  const [value, setValue] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const inputId = useId();
  const resultId = useId();

  useResultToast(save.data, save.state);
  useResultToast(test.data, test.state);
  useResultToast(remove.data, remove.state);

  useEffect(() => {
    if (save.state === 'idle' && save.data?.ok) {
      setValue('');
      onChanged?.();
    }
  }, [save.state, save.data]);

  useEffect(() => {
    if (remove.state === 'idle' && remove.data?.ok) {
      onChanged?.();
    }
  }, [remove.state, remove.data]);

  useEffect(() => {
    if (!confirmRemove) {
      return undefined;
    }

    const timer = setTimeout(() => setConfirmRemove(false), 4000);

    return () => clearTimeout(timer);
  }, [confirmRemove]);

  const fromEnvironment = status?.source === 'environment';
  const saving = save.state !== 'idle';
  const testing = test.state !== 'idle';
  const lastResult = test.data ?? save.data ?? remove.data;

  const runTest = () => {
    const body = new FormData();
    body.set('intent', 'test');
    body.set('name', field.name);
    body.set('value', value);
    test.submit(body, { method: 'post', action: ENDPOINT });
  };

  return (
    <div className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-center justify-between gap-3 mb-1.5">
        <label htmlFor={inputId} className="text-[13px] font-medium text-devr-elements-textSecondary">
          {field.label}
        </label>
        <StatusLine status={status} />
      </div>

      {fromEnvironment ? (
        <div className="flex flex-wrap items-center gap-2">
          <p id={inputId} className="flex-1 min-w-48 text-[13px] text-devr-elements-textTertiary">
            Set by your server’s settings, which take priority. Change it there.
          </p>
          {testable ? (
            <button type="button" className={secondaryButtonClass} onClick={runTest} disabled={testing}>
              {testing ? 'Testing…' : 'Test key'}
            </button>
          ) : null}
        </div>
      ) : (
        <save.Form
          method="post"
          action={ENDPOINT}
          className="flex flex-wrap items-center gap-2"
          aria-describedby={resultId}
        >
          <input type="hidden" name="intent" value="save" />
          <input type="hidden" name="name" value={field.name} />
          <input
            id={inputId}
            name="value"
            type={field.plain ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            placeholder={status?.source === 'saved' ? 'Paste a new value to replace it' : field.placeholder}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            disabled={!canSave}
            className={classNames(inputClass, 'flex-1 min-w-56 h-10 text-[14px]')}
          />
          <button type="submit" className={smallPrimary} disabled={!canSave || saving || !value.trim()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          {testable ? (
            <button
              type="button"
              className={secondaryButtonClass}
              onClick={runTest}
              disabled={testing || (!value.trim() && status?.source !== 'saved')}
            >
              {testing ? 'Testing…' : 'Test key'}
            </button>
          ) : null}
          {status?.source === 'saved' ? (
            <button
              type="button"
              className={classNames(
                secondaryButtonClass,
                confirmRemove ? 'text-red-600 dark:text-red-400 border-red-500/40' : '',
              )}
              disabled={remove.state !== 'idle'}
              onClick={() => {
                if (!confirmRemove) {
                  setConfirmRemove(true);
                  return;
                }

                setConfirmRemove(false);

                const body = new FormData();
                body.set('intent', 'remove');
                body.set('name', field.name);
                remove.submit(body, { method: 'post', action: ENDPOINT });
              }}
            >
              {confirmRemove ? 'Click again to remove' : 'Remove'}
            </button>
          ) : null}
        </save.Form>
      )}

      {/* Screen readers hear the latest result; sighted people also get a toast. */}
      <p id={resultId} role="status" aria-live="polite" className="sr-only">
        {lastResult && !testing && !saving ? lastResult.message : ''}
      </p>
    </div>
  );
}

export function WorkspaceKeyCard({
  service,
  statuses,
  canSave,
  compact = false,
}: {
  service: WorkspaceKeyService;
  statuses: Record<string, WorkspaceKeyStatus>;
  canSave: boolean;
  compact?: boolean;
}) {
  const headingId = useId();
  const connected = (statuses[service.fields[0]?.name]?.source ?? 'none') !== 'none';

  return (
    <section
      aria-labelledby={headingId}
      className={classNames(
        'rounded-[16px] border bg-devr-elements-background-depth-1 p-5',
        service.recommended ? 'border-accent-500/50' : 'border-devr-elements-borderColor',
        compact ? 'p-4' : '',
      )}
    >
      <div className="mb-4 flex items-start gap-3.5">
        <ServiceLogo id={service.id} name={service.name} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h3
              id={headingId}
              className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-devr-elements-textPrimary"
            >
              {service.name}
              {service.recommended ? (
                <span className="rounded-full bg-accent-500/10 px-2 py-0.5 text-[11px] font-medium text-accent-600 dark:text-accent-400">
                  Recommended
                </span>
              ) : null}
              {connected ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-green-500/10 px-2 py-0.5 text-[11px] font-medium text-green-700 dark:text-green-400">
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-green-500" /> Connected
                </span>
              ) : null}
            </h3>
            <a
              href={service.link}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 text-[12px] text-devr-elements-textSecondary underline-offset-2 hover:text-devr-elements-textPrimary hover:underline"
            >
              {service.linkLabel}
              <span aria-hidden="true" className="i-ph:arrow-up-right" />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </div>
          <p className="mt-1 text-[13px] text-devr-elements-textSecondary">{service.what}</p>
        </div>
      </div>
      {service.guides?.length ? (
        <div className="mb-4 space-y-2">
          {service.guides.map((guide) => (
            <details
              key={guide.title}
              className="rounded-[12px] border border-devr-elements-borderColor px-4 py-2.5 text-[13px]"
            >
              <summary className="cursor-pointer font-medium text-devr-elements-textPrimary">{guide.title}</summary>
              <ol className="mt-2 mb-1 list-decimal space-y-1 pl-5 text-devr-elements-textSecondary">
                {guide.steps.map((stepText) => (
                  <li key={stepText}>{stepText}</li>
                ))}
              </ol>
            </details>
          ))}
        </div>
      ) : null}
      <div className="divide-y divide-devr-elements-borderColor">
        {service.fields.map((field, index) => (
          <KeyField
            key={field.name}
            field={field}
            status={statuses[field.name]}
            testable={service.testable && index === 0}
            canSave={canSave}
          />
        ))}
      </div>
    </section>
  );
}

export function MissingSecretKeyNotice() {
  return (
    <p
      role="alert"
      className="mb-5 rounded-[12px] bg-orange-500/10 px-4 py-3 text-[13px] text-orange-800 dark:text-orange-300"
    >
      Keys can’t be saved yet: this server has no <code className="font-mono">TEAM_SECRET_KEY</code>, which Devr uses to
      lock keys away. The one-command install sets it for you; if you set up the server by hand, add a random value of
      32+ characters and restart. Keys already set on the server still work.
    </p>
  );
}
