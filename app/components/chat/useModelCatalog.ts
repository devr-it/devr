import Cookies from 'js-cookie';
import * as React from 'react';
import { parseApiKeys, replaceProviderModels } from './model-choice';
import * as keyEvents from '~/lib/api/apiKeys';
import * as cookieJar from '~/lib/api/secure-cookies';
import type { ModelInfo } from '~/lib/models/types';
import type { ProviderInfo } from '~/types/model';

/** `'all'` while the whole list loads, a provider name while one provider reloads. */
export type ModelLoading = string | undefined;

type KeyRing = Record<string, string>;

const KEY_COOKIE = 'apiKeys';
const EVERYTHING: ModelLoading = 'all';

async function requestModelList(path: string): Promise<ModelInfo[]> {
  const body: { modelList?: ModelInfo[] } = await fetch(path).then((res) => res.json());
  return body.modelList ?? [];
}

/** Reads the saved keys; a cookie that will not parse is thrown away so the key manager starts clean. */
function loadKeyRing(): KeyRing {
  if (typeof document === 'undefined') {
    return {};
  }

  const stored = Cookies.get(KEY_COOKIE);
  const ring = parseApiKeys(stored);
  const unreadable = Boolean(stored) && stored !== '{}' && Object.keys(ring).length === 0;

  if (unreadable) {
    cookieJar.removeSecureCookie(KEY_COOKIE);
  }

  return ring;
}

/**
 * Feeds the model picker: the models offered by the active providers and the
 * API keys typed into "More settings". When a key is saved (here or in
 * Settings) only that provider's models are fetched again.
 */
export function useModelCatalog(providerList: ProviderInfo[] | undefined) {
  const [apiKeys, setApiKeys] = React.useState<KeyRing>(loadKeyRing);
  const [modelList, setModelList] = React.useState<ModelInfo[]>([]);
  const [isModelLoading, setLoadingScope] = React.useState<ModelLoading>(EVERYTHING);

  // Full reload whenever the set of providers changes.
  React.useEffect(() => {
    setApiKeys(loadKeyRing());

    const names = (providerList ?? []).map((entry) => entry.name);

    if (names.length === 0) {
      setModelList([]);
      setLoadingScope(undefined);

      return undefined;
    }

    let stale = false;
    setLoadingScope(EVERYTHING);

    requestModelList(`/api/models?providers=${encodeURIComponent(names.join(','))}`)
      .then((models) => {
        if (!stale) {
          setModelList(models);
        }
      })
      .catch((reason) => console.error('Could not load the model list', reason))
      .finally(() => {
        if (!stale) {
          setLoadingScope(undefined);
        }
      });

    return () => {
      stale = true;
    };
  }, [providerList]);

  const refreshOne = React.useCallback(async (provider: string) => {
    setLoadingScope(provider);

    try {
      const fresh = await requestModelList(`/api/models/${encodeURIComponent(provider)}`);
      setModelList((previous) => replaceProviderModels(previous, provider, fresh));
    } catch (reason) {
      console.error(`Could not load models for ${provider}`, reason);
    } finally {
      setLoadingScope(undefined);
    }
  }, []);

  // Any key saved anywhere in the app arrives through this window event.
  React.useEffect(() => {
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<keyEvents.ApiKeysUpdatedDetail>).detail;
      setApiKeys(detail.apiKeys);
      void refreshOne(detail.providerName);
    };

    window.addEventListener(keyEvents.API_KEYS_UPDATED_EVENT, handle);

    return () => window.removeEventListener(keyEvents.API_KEYS_UPDATED_EVENT, handle);
  }, [refreshOne]);

  /* Persist first, then broadcast the same event Settings uses so every listener updates together. */
  const onApiKeysChange = React.useCallback(
    (providerName: string, apiKey: string) => {
      const ring: KeyRing = { ...apiKeys, [providerName]: apiKey };
      cookieJar.setSecureCookie(KEY_COOKIE, JSON.stringify(ring), { expires: 365 });

      const announcement = new CustomEvent<keyEvents.ApiKeysUpdatedDetail>(keyEvents.API_KEYS_UPDATED_EVENT, {
        detail: { apiKeys: ring, providerName },
      });
      window.dispatchEvent(announcement);
    },
    [apiKeys],
  );

  return { apiKeys, modelList, isModelLoading, onApiKeysChange };
}
