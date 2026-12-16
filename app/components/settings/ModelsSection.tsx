import { cloudExtension } from '@devr/cloud/extension';
import { useStore } from '@nanostores/react';
import jsCookie from 'js-cookie';
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'react-toastify';
import { OwnKeysSection } from './OwnKeysSection';
import { Group, inputClass, primaryButton, quietButton, SectionHeader, StatusPill, focusRing } from './ui';
import { getApiKeysFromCookies } from '~/components/chat/APIKeyManager';
import { useCloudEdition } from '~/components/team/StudioRail';
import { ServiceLogo } from '~/components/ui/ServiceLogo';
import { Switch as Toggle } from '~/components/ui/Switch';
import * as keyEvents from '~/lib/api/apiKeys';
import { setSecureCookie as writeSecureCookie } from '~/lib/api/secure-cookies';
import { useTeamDefaults } from '~/lib/hooks/useTeamDefaults';
import { LOCAL_PROVIDERS, providersStore, updateProviderSettings } from '~/lib/stores/providers';
import { FAST_MODE_MODEL, FASTER_BUILDS_COOKIE } from '~/lib/team/faster-builds';
import type { MemberKeysView } from '~/lib/team/member-keys';
import {
  PROVIDER_FRIENDLY,
  ROUTED_PROVIDERS,
  autoModeOf,
  friendlyModelName,
  isRoutedProvider,
} from '~/lib/team/model-catalog';
import { fastModePriceLabel } from '~/lib/team/model-prices';
import type { IProviderConfig as ProviderConfig } from '~/types/model';
import { classNames as cx } from '~/utils/classNames';

/*
 * Which AI services Devr may use, and the keys for them. Keys stay in
 * this browser (a cookie sent only to Devr); in team mode an admin sets
 * the services up on the server and this page just shows what is available.
 */

const LOCAL_LABELS: Record<string, { label: string; placeholder: string }> = {
  Ollama: { label: 'Ollama', placeholder: 'http://127.0.0.1:11434' },
  LMStudio: { label: 'LM Studio', placeholder: 'http://127.0.0.1:1234' },
  OpenAILike: { label: 'Any OpenAI-compatible server', placeholder: 'https://your-server.example.com/v1' },
};

/** Friendlier names where the internal provider id reads oddly. */
const PROVIDER_LABELS: Record<string, string> = {
  LMStudio: 'LM Studio',
  OpenAILike: 'OpenAI-compatible server',
};

const providerLabel = (name: string) => PROVIDER_LABELS[name] ?? name;

/** OpenRouter first (one key, every major model), then Anthropic and OpenAI, then the rest A–Z. */
function providerOrder(a: string, b: string) {
  const rank = (name: string) => {
    const index = (ROUTED_PROVIDERS as readonly string[]).indexOf(name);
    return index === -1 ? ROUTED_PROVIDERS.length : index;
  };

  return rank(a) - rank(b) || a.localeCompare(b);
}

function modelChoiceLabel(model: string) {
  const mode = autoModeOf(model);

  if (mode) {
    return mode === 'quality' ? 'Best quality' : mode === 'fast' ? 'Fast' : 'Auto';
  }

  return friendlyModelName(model);
}

/* Writes the key cookie, then tells open prompt boxes the keys changed. */
function saveKeys(apiKeys: Record<string, string>, providerName: string) {
  writeSecureCookie('apiKeys', JSON.stringify(apiKeys), { expires: 365 });

  const detail: keyEvents.ApiKeysUpdatedDetail = { apiKeys, providerName };
  window.dispatchEvent(new CustomEvent(keyEvents.API_KEYS_UPDATED_EVENT, { detail }));
}

/* The shared row layout: logo, name and status, then the on/off switch; extra settings drop below. */
function ProviderRowShell({
  logoId,
  label,
  summary,
  on,
  onToggle,
  children,
}: {
  logoId: string;
  label: string;
  summary: ReactNode;
  on: boolean;
  onToggle: (on: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <li className="border-b border-devr-elements-borderColor px-5 py-4 last:border-b-0">
      <div className="flex gap-3 items-center">
        <ServiceLogo id={logoId} name={label} size="md" />
        <div className="flex-1 min-w-0">{summary}</div>
        <Toggle checked={on} aria-label={`Use ${label}`} onCheckedChange={onToggle} />
      </div>
      {children}
    </li>
  );
}

function useServerKeys(names: string[]) {
  const [serverKeys, setServerKeys] = useState<Record<string, boolean>>({});
  const key = names.join(',');

  useEffect(() => {
    let active = true;

    void Promise.all(
      names.map(async (name) => {
        try {
          const response = await fetch(`/api/check-env-key?provider=${encodeURIComponent(name)}`);
          const data = (await response.json()) as { isSet?: boolean };

          return [name, Boolean(data.isSet)] as const;
        } catch {
          return [name, false] as const;
        }
      }),
    ).then((entries) => {
      if (active) {
        setServerKeys(Object.fromEntries(entries));
      }
    });

    return () => {
      active = false;
    };
  }, [key]);

  return serverKeys;
}

function KeyForm({
  provider,
  savedKey,
  onSaved,
}: {
  provider: ProviderConfig;
  savedKey: string;
  onSaved: (key: string) => void;
}) {
  const [value, setValue] = useState('');
  const id = useId();

  const submit = (submitted: FormEvent) => {
    submitted.preventDefault();

    const trimmed = value.trim();

    if (!trimmed) {
      return;
    }

    onSaved(trimmed);
    setValue('');
  };

  return (
    <form onSubmit={submit} className="mt-3 space-y-2" noValidate>
      <label htmlFor={id} className="block text-[13px] font-medium text-devr-elements-textPrimary">
        {savedKey ? 'Replace your key' : 'Your API key'}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={savedKey ? '••••••••' + savedKey.slice(-4) : 'Paste your key'}
          onChange={({ target }) => setValue(target.value)}
          className={inputClass}
        />
        <button type="submit" className={primaryButton} disabled={!value.trim()}>
          Save key
        </button>
      </div>
      {provider.getApiKeyLink ? (
        <a
          href={provider.getApiKeyLink}
          target="_blank"
          rel="noopener noreferrer"
          className={cx(
            'inline-flex items-center gap-1 rounded text-[13px] text-devr-elements-textSecondary underline-offset-2 hover:text-devr-elements-textPrimary hover:underline',
            focusRing,
          )}
        >
          {provider.labelForGetApiKey || 'Get a key'}
          <span aria-hidden="true" className="i-ph:arrow-up-right text-[12px]" />
        </a>
      ) : null}
    </form>
  );
}

function CloudProviderRow({
  provider,
  savedKey,
  serverKey,
  onKeyChange,
}: {
  provider: ProviderConfig;
  savedKey: string;
  serverKey: boolean;
  onKeyChange: (key: string | null) => void;
}) {
  const enabled = Boolean(provider.settings.enabled);
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const label = providerLabel(provider.name);

  let status: ReactNode = null;

  if (savedKey) {
    status = <StatusPill tone="good">Using your key</StatusPill>;
  } else if (serverKey) {
    status = <StatusPill tone="good">Ready</StatusPill>;
  } else if (enabled) {
    status = <StatusPill tone="bad">Needs a key</StatusPill>;
  }

  const toggle = (on: boolean) => {
    updateProviderSettings(provider.name, { ...provider.settings, enabled: on });
    toast.success(`${label} is ${on ? 'on' : 'off'}`);

    // Switching on with no key anywhere: open the key form straight away.
    if (on && !savedKey && !serverKey) {
      setExpanded(true);
    }
  };

  const summary = (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-medium text-devr-elements-textPrimary">{label}</span>
        {provider.name === 'OpenRouter' ? (
          <span className="rounded-full bg-accent-500/10 px-2 py-0.5 text-[11px] font-medium text-accent-600 dark:text-accent-400">
            Recommended
          </span>
        ) : null}
        {status}
      </div>
      {isRoutedProvider(provider.name) ? (
        <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">{PROVIDER_FRIENDLY[provider.name].blurb}</p>
      ) : null}
      {enabled ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded(!expanded)}
          className={cx(
            'mt-1 inline-flex items-center gap-1 rounded bg-transparent p-0 text-[13px] text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
            focusRing,
          )}
        >
          {savedKey ? 'Change key' : 'Add your key'}
          <span aria-hidden="true" className={expanded ? 'i-ph:caret-up' : 'i-ph:caret-down'} />
        </button>
      ) : (
        <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">Off</p>
      )}
    </>
  );

  return (
    <ProviderRowShell logoId={provider.name} label={label} summary={summary} on={enabled} onToggle={toggle}>
      {enabled && expanded ? (
        <div id={panelId}>
          <KeyForm provider={provider} savedKey={savedKey} onSaved={(key) => onKeyChange(key)} />
          {savedKey ? (
            <button type="button" className={`${quietButton} mt-2 -ml-3`} onClick={() => onKeyChange(null)}>
              Remove your key
            </button>
          ) : null}
        </div>
      ) : null}
    </ProviderRowShell>
  );
}

function isWebAddress(text: string): boolean {
  if (!URL.canParse(text)) {
    return false;
  }

  const { protocol } = new URL(text);

  return protocol === 'http:' || protocol === 'https:';
}

function LocalProviderRow({ provider }: { provider: ProviderConfig }) {
  const enabled = Boolean(provider.settings.enabled);
  const labels = LOCAL_LABELS[provider.name] ?? { label: provider.name, placeholder: 'http://127.0.0.1:8080' };
  const [address, setAddress] = useState(provider.settings.baseUrl ?? '');
  const id = useId();

  const save = (submitted: FormEvent) => {
    submitted.preventDefault();

    const trimmed = address.trim();

    // Empty clears the address; anything else must be a full http(s) URL.
    if (trimmed && !isWebAddress(trimmed)) {
      toast.error(`Enter a full address, such as ${labels.placeholder}`);
      return;
    }

    updateProviderSettings(provider.name, { ...provider.settings, baseUrl: trimmed || undefined });
    toast.success(`${labels.label} address saved`);
  };

  const toggle = (on: boolean) => {
    updateProviderSettings(provider.name, { ...provider.settings, enabled: on });
    toast.success(`${labels.label} is ${on ? 'on' : 'off'}`);
  };

  const summary = (
    <>
      <div className="text-[14px] font-medium text-devr-elements-textPrimary">{labels.label}</div>
      <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">{enabled ? 'On' : 'Off'}</p>
    </>
  );

  return (
    <ProviderRowShell logoId={provider.name} label={labels.label} summary={summary} on={enabled} onToggle={toggle}>
      {enabled ? (
        <form onSubmit={save} className="mt-3" noValidate>
          <label htmlFor={id} className="block text-[13px] font-medium text-devr-elements-textPrimary">
            Address
          </label>
          <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
            <input
              id={id}
              type="url"
              inputMode="url"
              spellCheck={false}
              value={address}
              placeholder={labels.placeholder}
              onChange={({ target }) => setAddress(target.value)}
              className={inputClass}
            />
            <button
              type="submit"
              className={primaryButton}
              disabled={address.trim() === (provider.settings.baseUrl ?? '')}
            >
              Save
            </button>
          </div>
        </form>
      ) : null}
    </ProviderRowShell>
  );
}

function TeamModels({ providers, defaultModel }: { providers: string[]; defaultModel?: string }) {
  return (
    <Group
      title="Available to your team"
      description="An admin set these up for everyone. There is nothing for you to configure."
    >
      <ul>
        {[...providers].sort(providerOrder).map((name) => (
          <li
            key={name}
            className="flex items-center justify-between gap-3 border-b border-devr-elements-borderColor px-5 py-3.5 last:border-b-0"
          >
            <span className="flex min-w-0 items-center gap-3">
              <ServiceLogo id={name} name={providerLabel(name)} size="md" />
              <span className="block min-w-0">
                <span className="block text-[14px] font-medium text-devr-elements-textPrimary">
                  {providerLabel(name)}
                </span>
                {isRoutedProvider(name) ? (
                  <span className="block text-[13px] text-devr-elements-textSecondary">
                    {PROVIDER_FRIENDLY[name].blurb}
                  </span>
                ) : null}
              </span>
            </span>
            <StatusPill tone="good">Ready</StatusPill>
          </li>
        ))}
      </ul>
      {defaultModel ? (
        <p className="border-t border-devr-elements-borderColor px-5 py-3 text-[13px] text-devr-elements-textSecondary">
          New chats start with {modelChoiceLabel(defaultModel)}
          {autoModeOf(defaultModel) === 'auto' ? ', which picks the right model for each step' : ''}. You can pick
          another in the prompt box.
        </p>
      ) : null}
    </Group>
  );
}

/** Opt-in fast mode for builds, with its price, off by default. */
function FasterBuilds() {
  const [on, setOn] = useState(() => jsCookie.get(FASTER_BUILDS_COOKIE) === 'true');
  const price = fastModePriceLabel(FAST_MODE_MODEL);
  const standard = fastModePriceLabel(FAST_MODE_MODEL, 1);

  return (
    <Group title="Speed">
      <div className="flex items-start justify-between gap-4 px-5 py-4">
        <div className="flex-none min-w-0">
          <p className="text-[14px] font-medium text-devr-elements-textPrimary">Faster builds</p>
          <p className="mt-0.5 max-w-[60ch] text-[13px] text-devr-elements-textSecondary">
            Claude Opus 5.5 writes your app up to 2.5 times faster, at twice the price: {price} instead of {standard}{' '}
            per million tokens in and out. Only with an Anthropic key; other models run as usual.
          </p>
        </div>
        <Toggle
          checked={on}
          aria-label="Faster builds"
          onCheckedChange={(wanted) => {
            writeSecureCookie(FASTER_BUILDS_COOKIE, String(wanted), { expires: 365 });
            setOn(wanted);
            toast.success(`Faster builds ${wanted ? 'on' : 'off'}`);
          }}
        />
      </div>
    </Group>
  );
}

export default function ModelsSection() {
  const providerMap = useStore(providersStore);
  const teamDefaults = useTeamDefaults();
  const cloudEdition = useCloudEdition();

  // Team mode: the person's own keys (loads only when signed in to a team).
  const [memberView, setMemberView] = useState<MemberKeysView | null>(null);
  const [keys, setKeys] = useState<Record<string, string>>(() => getApiKeysFromCookies());

  const { cloud, local } = useMemo(() => {
    const all = Object.entries(providerMap).map(([name, value]) => ({ ...value, name }) as ProviderConfig);

    return {
      cloud: all
        .filter((provider) => !LOCAL_PROVIDERS.includes(provider.name))
        .sort((a, b) => providerOrder(a.name, b.name)),
      local: all.filter((provider) => LOCAL_PROVIDERS.includes(provider.name)),
    };
  }, [providerMap]);

  const enabledCloud = cloud.filter((provider) => provider.settings.enabled).map((provider) => provider.name);
  const serverKeys = useServerKeys(enabledCloud);

  const changeKey = (providerName: string, key: string | null) => {
    const next = { ...keys };

    if (key) {
      next[providerName] = key;
    } else {
      delete next[providerName];
    }

    saveKeys(next, providerName);
    setKeys(next);
    toast.success(`${providerLabel(providerName)} key ${key ? 'saved' : 'removed'}`);
  };

  // An edition that runs builds on the platform's AI: personal keys are not used.
  if (cloudEdition) {
    return (
      <>
        <SectionHeader
          title="Models"
          description={cloudExtension.copy.modelsIncluded ?? 'Devr picks the right model for each step.'}
        />
        {teamDefaults && teamDefaults.providers.length > 0 ? (
          <TeamModels providers={teamDefaults.providers} defaultModel={teamDefaults.defaultModel} />
        ) : null}
        <FasterBuilds />
      </>
    );
  }

  if ((teamDefaults && teamDefaults.providers.length > 0) || memberView) {
    const teamProviders = memberView ? memberView.teamProviders : (teamDefaults?.providers ?? []);

    return (
      <>
        <SectionHeader title="Models" description="The AI services Devr uses to design and build your apps." />
        <OwnKeysSection onView={setMemberView} />
        {teamProviders.length > 0 && !(memberView && memberView.policy !== 'shared' && memberView.keys.length > 0) ? (
          <TeamModels providers={teamProviders} defaultModel={teamDefaults?.defaultModel} />
        ) : null}
        <FasterBuilds />
      </>
    );
  }

  return (
    <>
      <OwnKeysSection onView={setMemberView} />
      <SectionHeader
        title="Models"
        description="Turn on the AI services you want to use and add a key for each. Keys stay in this browser."
      />
      <Group
        title="Recommended"
        description="One OpenRouter key gives you every major model. Have Anthropic or OpenAI keys? Add them too: Devr uses whatever you add and picks the right model for each step."
      >
        <ul>
          {cloud
            .filter((provider) => isRoutedProvider(provider.name))
            .map((provider) => (
              <CloudProviderRow
                key={provider.name}
                provider={provider}
                savedKey={keys[provider.name] ?? ''}
                serverKey={Boolean(serverKeys[provider.name]) && !keys[provider.name]}
                onKeyChange={(key) => changeKey(provider.name, key)}
              />
            ))}
        </ul>
      </Group>
      <Group title="More AI services" description="Optional. Pick these by name in the prompt box.">
        <ul>
          {cloud
            .filter((provider) => !isRoutedProvider(provider.name))
            .map((provider) => (
              <CloudProviderRow
                key={provider.name}
                provider={provider}
                savedKey={keys[provider.name] ?? ''}
                serverKey={Boolean(serverKeys[provider.name]) && !keys[provider.name]}
                onKeyChange={(key) => changeKey(provider.name, key)}
              />
            ))}
        </ul>
      </Group>
      <FasterBuilds />
      {local.length > 0 ? (
        <Group
          title="Models on your own computer or server"
          description="For advanced setups such as Ollama or LM Studio."
        >
          <ul>
            {local.map((provider) => (
              <LocalProviderRow key={provider.name} provider={provider} />
            ))}
          </ul>
        </Group>
      ) : null}
    </>
  );
}
