import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ServiceLogo } from '~/components/ui/ServiceLogo';
import { useCanEdit } from '~/lib/hooks/useCanEdit';
import { CONNECTORS, SECRET_NAME, type ProjectSecret, type SecretEnv } from '~/lib/team/connectors';
import { userMessage } from '~/utils/userMessage';

/*
 * Settings → Secrets: the project's keys for Dev and Prod. A value is typed
 * once and never shown again (only a short hint comes back); connectors read
 * secrets on the app host, so they never reach the browser.
 */

const ENVIRONMENTS: ReadonlyArray<readonly [SecretEnv, string]> = [
  ['dev', 'Dev'],
  ['prod', 'Prod'],
];

const INPUT_LOOK =
  'rounded-[10px] border border-devr-elements-borderColor bg-devr-elements-background-depth-2 px-3 py-2 text-[13px] text-devr-elements-textPrimary outline-none focus:border-devr-elements-borderColorActive';

const NOTE = 'text-[13px] text-devr-elements-textSecondary';

type Reply = { secrets?: ProjectSecret[]; error?: string } | null;

const readReply = (response: Response) => (response.json() as Promise<Reply>).catch(() => null);

/** POSTs a change to /api/secrets; throws with the server's reason when it refuses. */
async function changeSecret(change: {
  op: 'set' | 'delete';
  project: string;
  env: SecretEnv;
  name: string;
  value?: string;
}) {
  const response = await fetch('/api/secrets', {
    method: 'POST',
    body: JSON.stringify(change),
    headers: { 'content-type': 'application/json' },
  });

  if (!response.ok) {
    throw new Error((await readReply(response))?.error ?? 'Could not save.');
  }
}

const connectorFor = (secretName: string) => CONNECTORS.find((connector) => connector.secret === secretName);

const messageOf = (failure: unknown) => userMessage(failure, 'Could not save. Try again.');

function SecretRow({ secret, onRemove }: { secret: ProjectSecret; onRemove?: () => void }) {
  const connector = connectorFor(secret.name);

  return (
    <li className="flex items-center gap-3 px-3 py-2 text-[13px]">
      <span className="w-10 text-[11px] font-semibold uppercase text-devr-elements-textTertiary">{secret.env}</span>
      {connector && <ServiceLogo id={connector.id} name={connector.name} size="xs" />}
      <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-devr-elements-textPrimary">
        {secret.name}
      </span>
      <span className="font-mono text-[12px] text-devr-elements-textTertiary">{secret.hint}</span>
      {onRemove ? (
        <button
          type="button"
          aria-label={`Remove ${secret.name} (${secret.env})`}
          onClick={onRemove}
          className="rounded-md bg-transparent p-1 text-devr-elements-textTertiary hover:text-devr-elements-textPrimary"
        >
          <span className="i-ph:trash text-[15px]" />
        </button>
      ) : null}
    </li>
  );
}

export function SecretsSection({ project }: { project: string | undefined }) {
  const canEdit = useCanEdit();
  const [list, setList] = useState<ProjectSecret[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: '', value: '' });
  const [targets, setTargets] = useState<SecretEnv[]>(['dev', 'prod']);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    if (!project) {
      return;
    }

    const response = await fetch(`/api/secrets?project=${encodeURIComponent(project)}`);
    const reply = await readReply(response);

    if (response.ok && reply?.secrets) {
      setList(reply.secrets);
    } else {
      setProblem(reply?.error ?? 'Could not load secrets.');
    }
  }, [project]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!project) {
    return <p className={NOTE}>Start the project first.</p>;
  }

  const secretName = draft.name.trim().toUpperCase();
  const ready = targets.length > 0 && draft.value.trim() !== '' && SECRET_NAME.test(secretName);
  const taken = new Set(list?.map((secret) => secret.name));

  /** Runs a change, clears the old error, reports a new one, then reloads the list. */
  const attempt = async (work: () => Promise<void>) => {
    setProblem(null);

    try {
      await work();
      await refresh();
    } catch (failure) {
      setProblem(messageOf(failure));
    }
  };

  const submit = async (submitEvent: FormEvent) => {
    submitEvent.preventDefault();

    if (!ready || saving) {
      return;
    }

    setSaving(true);
    await attempt(async () => {
      for (const env of targets) {
        await changeSecret({ op: 'set', project, env, name: secretName, value: draft.value });
      }

      setDraft({ name: '', value: '' });
    });
    setSaving(false);
  };

  const toggleTarget = (env: SecretEnv, on: boolean) =>
    setTargets((chosen) => (on ? chosen.concat(env) : chosen.filter((item) => item !== env)));

  return (
    <div className="space-y-3">
      {list?.length ? (
        <ul className="divide-y divide-devr-elements-borderColor rounded-[10px] border border-devr-elements-borderColor">
          {list.map((secret) => (
            <SecretRow
              key={`${secret.env}:${secret.name}`}
              secret={secret}
              onRemove={
                canEdit
                  ? () =>
                      void attempt(() => changeSecret({ op: 'delete', project, env: secret.env, name: secret.name }))
                  : undefined
              }
            />
          ))}
        </ul>
      ) : (
        list && <p className={NOTE}>No secrets yet.</p>
      )}

      {canEdit ? (
        <>
          <div className="flex flex-wrap gap-1.5">
            {CONNECTORS.filter((connector) => !taken.has(connector.secret)).map((connector) => (
              <button
                key={connector.id}
                type="button"
                title={connector.what}
                onClick={() => setDraft((current) => ({ ...current, name: connector.secret }))}
                className="inline-flex items-center gap-1.5 rounded-full border border-devr-elements-borderColor bg-transparent py-1 pl-1.5 pr-3 text-[12px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary"
              >
                <ServiceLogo id={connector.id} name={connector.name} size="xs" />+ {connector.name}
              </button>
            ))}
          </div>

          <form onSubmit={(submitEvent) => void submit(submitEvent)} className="grid gap-2">
            <div className="flex flex-wrap gap-2">
              <input
                aria-label="Secret name"
                placeholder="NAME"
                spellCheck={false}
                value={draft.name}
                onChange={(input) => setDraft({ ...draft, name: input.target.value.toUpperCase() })}
                className={`${INPUT_LOOK} w-56 font-mono`}
              />
              <input
                type="password"
                aria-label="Secret value"
                autoComplete="off"
                placeholder={connectorFor(secretName)?.keyHint ?? 'Value'}
                value={draft.value}
                onChange={(input) => setDraft({ ...draft, value: input.target.value })}
                className={`${INPUT_LOOK} min-w-[200px] flex-1`}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {ENVIRONMENTS.map(([env, label]) => (
                <label key={env} className="flex items-center gap-1.5 text-[12.5px] text-devr-elements-textSecondary">
                  <input
                    type="checkbox"
                    checked={targets.includes(env)}
                    onChange={(box) => toggleTarget(env, box.target.checked)}
                  />
                  {label}
                </label>
              ))}
              <button
                type="submit"
                disabled={saving || !ready}
                className="ml-auto rounded-[10px] bg-accent-500 px-3.5 py-1.5 text-[13px] font-medium text-onaccent disabled:opacity-40"
              >
                {taken.has(secretName) ? 'Replace' : 'Add secret'}
              </button>
            </div>
          </form>
        </>
      ) : null}

      {problem && <p className="text-[12.5px] text-devr-elements-icon-error">{problem}</p>}
    </div>
  );
}
