import { useStore } from '@nanostores/react';
import { atom, computed, map } from 'nanostores';
import { setSecureCookie } from '~/lib/api/secure-cookies';
import type { IProviderConfig, IProviderSetting } from '~/types/model';
import { PROVIDER_LIST } from '~/utils/constants';

/*
 * Which AI providers are switched on in this browser, and where self-hosted
 * ones live. Saved in localStorage for the Studio and mirrored to the
 * `providers` cookie, which the server reads on every model request.
 */

/** Providers that run on the person's own machine or server and take an address. */
export const LOCAL_PROVIDERS: readonly string[] = ['Ollama', 'LMStudio', 'OpenAILike'];

export const PROVIDER_SETTINGS_KEY = 'provider_settings';

export type ProviderConfigs = Record<string, IProviderConfig>;

const inBrowser = typeof window !== 'undefined';

function readSaved(): Record<string, IProviderSetting> {
  if (!inBrowser) {
    return {};
  }

  try {
    const parsed = JSON.parse(localStorage.getItem(PROVIDER_SETTINGS_KEY) || '{}') as Record<string, unknown>;
    const saved: Record<string, IProviderSetting> = {};

    for (const [name, value] of Object.entries(parsed)) {
      // Entries are either the settings themselves or a full config holding them.
      const settings = (value as { settings?: unknown })?.settings ?? value;

      if (settings && typeof settings === 'object') {
        saved[name] = settings as IProviderSetting;
      }
    }

    return saved;
  } catch {
    return {};
  }
}

function initialConfigs(): ProviderConfigs {
  const saved = readSaved();
  const configs: ProviderConfigs = {};

  // Every provider starts off; onboarding, Settings or the team switches it on.
  for (const provider of PROVIDER_LIST) {
    configs[provider.name] = { ...provider, settings: { enabled: false, ...saved[provider.name] } };
  }

  return configs;
}

export const providersStore = map<ProviderConfigs>(initialConfigs());

/** Just the settings of every provider, as saved and as the server reads them. */
export function providerSettings(configs: ProviderConfigs = providersStore.get()): Record<string, IProviderSetting> {
  return Object.fromEntries(Object.entries(configs).map(([name, config]) => [name, config.settings]));
}

const activeProviders = computed(providersStore, (configs) =>
  Object.values(configs).filter((config) => config.settings.enabled),
);

/** The providers switched on in this browser, for model pickers. */
export function useActiveProviders(): IProviderConfig[] {
  return useStore(activeProviders);
}

function persist(configs: ProviderConfigs) {
  if (!inBrowser) {
    return;
  }

  const settings = JSON.stringify(providerSettings(configs));
  localStorage.setItem(PROVIDER_SETTINGS_KEY, settings);
  setSecureCookie('providers', settings);
}

export function updateProviderSettings(name: string, settings: IProviderSetting) {
  const current = providersStore.get()[name];

  if (!current) {
    return;
  }

  providersStore.setKey(name, { ...current, settings: { ...current.settings, ...settings } });
  persist(providersStore.get());
}

/*
 * Team mode: providers with a key on the server are switched on for every
 * member and the rest are switched off, so nobody has to set anything up.
 * `teamDefaultsStore` tells the model picker which model new chats start with.
 */
export interface TeamDefaults {
  providers: string[];
  defaultProvider?: string;
  defaultModel?: string;

  /** Devr Cloud: AI runs on the platform's keys; personal key entry is hidden. */
  platformKeysOnly?: boolean;
}

export const teamDefaultsStore = atom<TeamDefaults | null>(null);

/** Loads the team's AI services (and the person's own), e.g. again after they save their own key. */
export async function refreshTeamDefaults() {
  if (!inBrowser) {
    return;
  }

  try {
    const response = await fetch('/api/team-config', { credentials: 'same-origin' });

    if (!response.ok) {
      return;
    }

    const config = (await response.json()) as { teamMode?: boolean } & Partial<TeamDefaults>;

    const providers = Array.isArray(config.providers) ? config.providers : [];

    // A Devr Cloud server says so even before its platform keys are set: nobody there picks a model.
    if (!config.teamMode || (providers.length === 0 && config.platformKeysOnly !== true)) {
      return;
    }

    const enabled = new Set(providers);
    const next: ProviderConfigs = {};

    for (const [name, provider] of Object.entries(providersStore.get())) {
      next[name] = { ...provider, settings: { ...provider.settings, enabled: enabled.has(name) } };
    }

    providersStore.set(next);
    persist(next);
    teamDefaultsStore.set({
      providers,
      defaultProvider: config.defaultProvider,
      defaultModel: config.defaultModel,
      platformKeysOnly: config.platformKeysOnly === true,
    });
  } catch (error) {
    console.error('Could not load the team AI settings:', error);
  }
}

if (inBrowser) {
  // The server reads the cookie, so make sure it matches what this browser saved.
  persist(providersStore.get());
  void refreshTeamDefaults();
}
