import { useEffect, useId, useState, type FormEvent } from 'react';
import { toast as notify } from 'react-toastify';
import { Group, StatusPill, focusRing, inputClass, primaryButton, quietButton, secondaryButton } from './ui';
import { confirmAction } from '~/components/ui/ConfirmHost';
import { ServiceLogo } from '~/components/ui/ServiceLogo';
import { refreshTeamDefaults } from '~/lib/stores/integrations/providers';
import type { AiKeysPolicy, MemberKeyActionResult, MemberKeysView } from '~/lib/team/member-keys';
import { PROVIDER_FRIENDLY, ROUTED_PROVIDERS, type RoutedProvider } from '~/lib/team/model-catalog';
import { classNames as cx } from '~/utils/classNames';

/*
 * Team mode: a person's own AI keys. Saved on the server, encrypted, used only for their own
 * builds and billed to their own account. Admins choose whether people may build on the team's
 * keys when they have none.
 */

const SERVICES: Record<RoutedProvider, { label: string; link: string; linkLabel: string }> = {
  Anthropic: {
    label: 'Anthropic',
    link: 'https://console.anthropic.com/settings/keys',
    linkLabel: 'Create a key at console.anthropic.com',
  },
  OpenAI: {
    label: 'OpenAI',
    link: 'https://platform.openai.com/api-keys',
    linkLabel: 'Create a key at platform.openai.com',
  },
  OpenRouter: { label: 'OpenRouter', link: 'https://openrouter.ai/keys', linkLabel: 'Create a key at openrouter.ai' },
};

/* One change to the person's keys; an unreadable reply becomes a plain failure. */
async function post(change: Record<string, unknown>): Promise<MemberKeyActionResult> {
  const reply = await fetch('/api/my-keys', {
    method: 'POST',
    body: JSON.stringify(change),
    headers: { 'content-type': 'application/json' },
  });

  try {
    return (await reply.json()) as MemberKeyActionResult;
  } catch {
    return { ok: false, message: 'Something went wrong. Try again.' } as MemberKeyActionResult;
  }
}

function KeyRow({
  provider,
  hint,
  onChange,
}: {
  provider: RoutedProvider;
  hint: string | null;
  onChange: (view: MemberKeysView | undefined) => void;
}) {
  const service = SERVICES[provider];
  const [formShown, setFormShown] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const id = useId();

  const save = async (submitted: FormEvent) => {
    submitted.preventDefault();

    if (!value.trim() || busy) {
      return;
    }

    setBusy(true);
    setProblem('');

    const result = await post({ intent: 'save', provider, value: value.trim() });
    setBusy(false);

    if (!result.ok) {
      setProblem(result.message);
      return;
    }

    setValue('');
    setFormShown(false);
    onChange(result.view);
    notify.success(result.message);
  };

  const remove = async () => {
    const confirmed = await confirmAction({
      title: `Remove your ${service.label} key?`,
      description: 'Your builds go back to the team’s key, if your team allows it.',
      confirmLabel: 'Remove',
      destructive: true,
    });

    if (!confirmed) {
      return;
    }

    const result = await post({ intent: 'remove', provider });
    onChange(result.view);
    notify[result.ok ? 'success' : 'error'](result.message);
  };

  return (
    <li className="border-b border-devr-elements-borderColor px-5 py-3.5 last:border-b-0">
      <div className="flex justify-between gap-3 items-center">
        <span className="flex min-w-0 items-center gap-3">
          <ServiceLogo id={provider} name={service.label} size="md" />
          <span className="block min-w-0">
            <span className="block text-[14px] font-medium text-devr-elements-textPrimary">{service.label}</span>
            <span className="block text-[13px] text-devr-elements-textSecondary">
              {hint ? `Your key ${hint}` : PROVIDER_FRIENDLY[provider].blurb}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {hint ? <StatusPill tone="good">Yours</StatusPill> : null}
          {hint ? (
            <button type="button" className={quietButton} onClick={remove}>
              Remove
            </button>
          ) : null}
          {provider === 'OpenRouter' && !hint ? (
            <a href="/api/my-keys/openrouter" className={primaryButton}>
              Sign in with OpenRouter
            </a>
          ) : null}
          <button type="button" className={secondaryButton} onClick={() => setFormShown(!formShown)}>
            {formShown ? 'Cancel' : hint ? 'Replace' : provider === 'OpenRouter' ? 'Paste a key' : 'Add key'}
          </button>
        </span>
      </div>
      {formShown ? (
        <form onSubmit={save} className="mt-3 space-y-2" noValidate>
          <label htmlFor={id} className="block text-[13px] font-medium text-devr-elements-textPrimary">
            Your {service.label} API key
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id={id}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={value}
              placeholder="Paste your key"
              aria-invalid={problem !== ''}
              aria-describedby={problem ? `${id}-error` : undefined}
              onChange={({ target }) => setValue(target.value)}
              className={inputClass}
            />
            <button type="submit" className={primaryButton} disabled={!value.trim() || busy}>
              {busy ? 'Checking…' : 'Check and save'}
            </button>
          </div>
          {problem ? (
            <p id={`${id}-error`} role="alert" className="text-[13px] text-devr-elements-icon-error">
              {problem}
            </p>
          ) : null}
          <a
            href={service.link}
            target="_blank"
            rel="noreferrer noopener"
            className={cx(
              'inline-flex items-center gap-1 rounded text-[13px] text-devr-elements-textSecondary underline-offset-2 hover:text-devr-elements-textPrimary hover:underline',
              focusRing,
            )}
          >
            {service.linkLabel}
            <span aria-hidden="true" className="i-ph:arrow-up-right text-[12px]" />
          </a>
        </form>
      ) : null}
    </li>
  );
}

const POLICIES: Array<{ value: AiKeysPolicy; title: string; body: string }> = [
  {
    value: 'shared',
    title: 'Shared organization key',
    body: 'Everyone builds on the organization’s key, within the limits in Settings → Usage. Personal keys aren’t used.',
  },
  {
    value: 'shared-byok',
    title: 'Shared key, people may add their own',
    body: 'The organization’s key by default. Anyone who adds their own key builds on it instead, billed to them.',
  },
  {
    value: 'byok',
    title: 'Everyone brings their own key',
    body: 'Nobody builds on the organization’s key. Each person adds their own in Settings → Models before building.',
  },
];

function PolicyPicker({
  policy,
  canEdit,
  onChange,
}: {
  policy: AiKeysPolicy;
  canEdit: boolean;
  onChange: (view?: MemberKeysView) => void;
}) {
  const [busy, setBusy] = useState(false);

  const choose = async (value: AiKeysPolicy) => {
    if (value === policy || busy || !canEdit) {
      return;
    }

    setBusy(true);

    const result = await post({ intent: 'policy', policy: value });
    setBusy(false);
    onChange(result.view);
    notify[result.ok ? 'success' : 'error'](result.message);
  };

  return (
    <Group
      title="Who pays for AI"
      description={canEdit ? 'Only you, the owner, can change this.' : 'Only the organization’s owner can change this.'}
    >
      <div role="radiogroup" aria-label="Who pays for AI" className="divide-y divide-devr-elements-borderColor">
        {POLICIES.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={policy === option.value}
            aria-disabled={!canEdit}
            disabled={busy || (!canEdit && policy !== option.value)}
            onClick={() => void choose(option.value)}
            className={cx(
              'flex w-full items-start gap-3 px-5 py-3.5 text-left',
              canEdit ? 'hover:bg-devr-elements-item-backgroundActive' : 'cursor-default',
              !canEdit && policy !== option.value && 'opacity-60',
              focusRing,
            )}
          >
            <span
              aria-hidden="true"
              className={cx(
                'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                policy === option.value
                  ? 'border-devr-elements-item-contentAccent'
                  : 'border-devr-elements-borderColor',
              )}
            >
              {policy === option.value ? (
                <span className="h-2 w-2 rounded-full bg-devr-elements-item-contentAccent" />
              ) : null}
            </span>
            <span className="block min-w-0">
              <span className="block text-[14px] font-medium text-devr-elements-textPrimary">{option.title}</span>
              <span className="block text-[13px] text-devr-elements-textSecondary">{option.body}</span>
            </span>
          </button>
        ))}
      </div>
    </Group>
  );
}

/** "Your own AI keys" plus, for admins, who pays. Returns the loaded view so the page can adapt. */
export function OwnKeysSection({ onView }: { onView?: (view: MemberKeysView) => void }) {
  const [view, setView] = useState<MemberKeysView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const update = (next?: MemberKeysView) => {
    if (next) {
      setView(next);
      onView?.(next);
    }
  };

  // After a key is saved or removed, the model picker learns which services this person can use.
  const changed = (next?: MemberKeysView) => {
    update(next);
    void refreshTeamDefaults();
  };

  useEffect(() => {
    // Back from "Sign in with OpenRouter": say how it went, then tidy the address.
    const params = new URLSearchParams(window.location.search);
    const result = params.get('openrouter');

    if (result) {
      if (result === 'connected') {
        notify.success('OpenRouter connected. Your builds now use your own OpenRouter account.');
        void refreshTeamDefaults();
      } else if (result === 'cancelled') {
        notify.info('OpenRouter sign-in cancelled.');
      } else {
        notify.error('OpenRouter sign-in didn’t finish. Try again, or paste a key instead.');
      }

      params.delete('openrouter');
      window.history.replaceState(null, '', `${window.location.pathname}${params.size ? `?${params}` : ''}`);
    }
  }, []);

  useEffect(() => {
    let active = true;

    fetch('/api/my-keys')
      .then((response) => (response.ok ? (response.json() as Promise<MemberKeysView>) : Promise.reject()))
      .then((next) => {
        if (active) {
          update(next);
        }
      })
      .catch(() => active && setLoadFailed(true));

    return () => {
      active = false;
    };
  }, []);

  if (loadFailed) {
    return null;
  }

  if (!view) {
    // Outside team mode this never loads, so nothing shows.
    return null;
  }

  const saved = new Map(view.keys.map((key) => [key.provider, key.hint]));
  const usingOwn = view.keys.length > 0;

  const description = usingOwn
    ? 'Your builds use only your own keys and are billed to your account. Nobody else can see or use them.'
    : view.policy === 'byok' || view.teamProviders.length === 0
      ? 'Connect your own AI to start building. It’s used only for your builds, and nobody else can see or use it.'
      : 'Optional. Add your own key and your builds are billed to your account instead of the team’s. Nobody else can see or use it.';

  if (view.policy === 'shared') {
    return (
      <>
        <Group
          title="AI for your builds"
          description="Your organization pays for AI: everyone builds on its key, within the limits in Settings → Usage."
        >
          <p className="px-5 py-3 text-[13px] text-devr-elements-textSecondary">
            {view.teamProviders.length > 0
              ? `Builds use the organization’s ${view.teamProviders.join(', ')} key.`
              : 'The organization hasn’t added its key yet. Ask the owner to add one in Workspace keys.'}
          </p>
        </Group>
        {view.isAdmin ? <PolicyPicker policy={view.policy} canEdit={view.isOwner} onChange={update} /> : null}
      </>
    );
  }

  return (
    <>
      <Group title="Your own AI keys" description={description}>
        <ul>
          {ROUTED_PROVIDERS.map((provider) => (
            <KeyRow key={provider} provider={provider} hint={saved.get(provider) ?? null} onChange={changed} />
          ))}
        </ul>
        <p className="border-t border-devr-elements-borderColor px-5 py-3 text-[13px] text-devr-elements-textSecondary">
          {usingOwn
            ? 'Your builds now use your own key.'
            : view.policy === 'byok'
              ? 'You can’t build until you add a key.'
              : view.teamProviders.length > 0
                ? 'Right now your builds use the team’s key.'
                : 'Your team has no shared key, so add your own to build.'}{' '}
          Uses pay-as-you-go usage with the AI service. A Claude or ChatGPT subscription can’t be used by other apps.
        </p>
      </Group>
      {view.isAdmin ? <PolicyPicker policy={view.policy} canEdit={view.isOwner} onChange={update} /> : null}
    </>
  );
}
