import Cookies from 'js-cookie';
import { useCallback, useEffect, useState } from 'react';
import { AUTO_MIGRATION_KEY, parseApiKeys, startingModel } from './model-choice';
import { API_KEYS_UPDATED_EVENT, type ApiKeysUpdatedDetail } from '~/lib/api/apiKeys';
import { setSecureCookie } from '~/lib/api/secure-cookies';
import { AUTO_MODEL } from '~/lib/team/model-catalog';
import type { ProviderInfo } from '~/types/model';
import { DEFAULT_PROVIDER, PROVIDER_LIST } from '~/utils/constants';

const COOKIE_DAYS = 30;

/** The scripted provider the end-to-end smoke test replays against (dev builds only). */
export const SMOKE_TEST_PROVIDER: ProviderInfo = {
  name: 'replay-test',
  staticModels: [{ name: 'model-test', label: 'model-test', provider: 'replay-test', maxTokenAllowed: 200000 }],
};

function initialChoice(smokeTest: boolean): { model: string; provider: ProviderInfo } {
  if (smokeTest) {
    return { model: 'model-test', provider: SMOKE_TEST_PROVIDER };
  }

  const start = startingModel({
    savedModel: Cookies.get('selectedModel'),
    savedProvider: Cookies.get('selectedProvider'),
    migrated: Boolean(localStorage.getItem(AUTO_MIGRATION_KEY)),
    autoModel: AUTO_MODEL,
  });

  if (start.migrateToAuto) {
    localStorage.setItem(AUTO_MIGRATION_KEY, '1');
    setSecureCookie('selectedModel', start.model, { expires: COOKIE_DAYS });
    setSecureCookie('selectedProvider', 'Anthropic', { expires: COOKIE_DAYS });
  }

  const provider = (PROVIDER_LIST.find((item) => item.name === start.providerName) ?? DEFAULT_PROVIDER) as ProviderInfo;

  return { model: start.model, provider };
}

/** The model and provider messages are sent with, remembered in cookies across visits. */
export function useModelChoice(smokeTest: boolean) {
  const [choice, setChoice] = useState(() => initialChoice(smokeTest));

  const changeModel = useCallback((model: string) => {
    setChoice((current) => ({ ...current, model }));
    setSecureCookie('selectedModel', model, { expires: COOKIE_DAYS });
  }, []);

  const changeProvider = useCallback((provider: ProviderInfo) => {
    setChoice((current) => ({ ...current, provider }));
    setSecureCookie('selectedProvider', provider.name, { expires: COOKIE_DAYS });
  }, []);

  return { model: choice.model, provider: choice.provider, changeModel, changeProvider };
}

/** The API keys the person saved, kept in step with Settings and the key manager. */
export function useStoredApiKeys() {
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});

  useEffect(() => {
    setApiKeys(parseApiKeys(Cookies.get('apiKeys')));

    const onUpdated = (event: Event) => setApiKeys((event as CustomEvent<ApiKeysUpdatedDetail>).detail.apiKeys);
    window.addEventListener(API_KEYS_UPDATED_EVENT, onUpdated);

    return () => window.removeEventListener(API_KEYS_UPDATED_EVENT, onUpdated);
  }, []);

  return apiKeys;
}
