import jsCookie from 'js-cookie';
import { type KeyboardEvent, useState, useEffect } from 'react';
import { createServerKeyCheck, keyStatus, parseStoredKeys } from './api-key-status';
import { IconButton as RoundButton } from '~/components/ui/IconButton';
import { type ProviderInfo } from '~/types/model';
import { classNames as cx } from '~/utils/classNames';

type APIKeyManagerProps = {
  apiKey: string;
  provider: ProviderInfo;

  /** Saves the key; the parent persists it and tells the rest of the app. */
  setApiKey(key: string): void;

  /* Accepted for older callers; the link and its label come from the provider. */
  getApiKeyLink?: string | undefined;
  labelForGetApiKey?: string | undefined;
};

const SMALL_ICON = 'w-4 h-4';

/** The keys typed into Devr, by service name. */
export function getApiKeysFromCookies(): Record<string, string> {
  return parseStoredKeys(jsCookie.get('apiKeys'));
}

const serverHasKey = createServerKeyCheck(async (provider) => {
  const response = await fetch(`/api/check-env-key?provider=${encodeURIComponent(provider)}`);

  if (!response.ok) {
    throw new Error(`Key check failed (${response.status})`);
  }

  return Boolean(((await response.json()) as { isSet?: unknown }).isSet);
});

/*
 * The "API key" row under the model menu: says whether the chosen service has
 * a key and lets the person type one in.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- public name used across the app
export const APIKeyManager = ({ provider, apiKey, setApiKey }: APIKeyManagerProps) => {
  const [draft, setDraft] = useState<string | null>(null);
  const [serverKey, setServerKey] = useState(false);
  const providerName = provider.name;

  useEffect(() => {
    let current = true;
    setDraft(null);
    setServerKey(false);
    serverHasKey(providerName).then(
      (isSet) => current && setServerKey(isSet),
      (error: unknown) => console.error('Could not check for a server API key', error),
    );

    return () => {
      current = false;
    };
  }, [providerName]);

  const editing = draft !== null;
  const status = keyStatus(apiKey, serverKey);

  const save = () => {
    const typed = draft?.trim();

    if (typed !== undefined && typed !== apiKey) {
      setApiKey(typed);
    }

    setDraft(null);
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setDraft(null);
    }

    if (event.key === 'Enter') {
      save();
    }
  };

  return (
    <div className="flex items-center justify-between px-1 py-3">
      <div className="flex flex-1 items-center gap-2">
        <span className="text-sm font-medium text-devr-elements-textSecondary">{providerName} API Key:</span>
        {!editing && (
          <span className={cx('gap-2 flex items-center', status.set ? 'text-green-500' : 'text-red-500')}>
            <span
              aria-hidden="true"
              className={cx(SMALL_ICON, status.set ? 'i-ph:check-circle-fill' : 'i-ph:x-circle-fill')}
            />
            <span className="text-xs">{status.label}</span>
          </span>
        )}
      </div>

      <div className="shrink-0 gap-2 flex items-center">
        {editing ? (
          <div className="gap-2 flex items-center">
            <input
              type="password"
              autoFocus
              autoComplete="off"
              aria-label={`${providerName} API key`}
              placeholder="Enter API Key"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKey}
              className="w-[300px] rounded border border-devr-elements-borderColor bg-devr-elements-prompt-background px-3 py-1.5 text-sm text-devr-elements-textPrimary focus:outline-none focus:ring-2 focus:ring-devr-elements-focus"
            />
            <RoundButton
              onClick={save}
              title="Save API Key"
              className="text-green-500 bg-green-500/10 hover:bg-green-500/20"
            >
              <span className={cx('i-ph:check', SMALL_ICON)} />
            </RoundButton>
            <RoundButton
              onClick={() => setDraft(null)}
              title="Cancel"
              className="text-red-500 bg-red-500/10 hover:bg-red-500/20"
            >
              <span className={cx('i-ph:x', SMALL_ICON)} />
            </RoundButton>
          </div>
        ) : (
          <>
            <RoundButton
              onClick={() => setDraft(apiKey)}
              title="Edit API Key"
              className="text-blue-500 bg-blue-500/10 hover:bg-blue-500/20"
            >
              <span className={cx('i-ph:pencil-simple', SMALL_ICON)} />
            </RoundButton>
            {provider.getApiKeyLink && !apiKey && (
              <a
                href={provider.getApiKeyLink}
                rel="noreferrer noopener"
                target="_blank"
                title="Get API Key"
                className="flex items-center gap-2 rounded-md bg-accent-500/10 p-1 text-accent-500 hover:bg-accent-500/20"
              >
                <span className="whitespace-nowrap text-xs">{provider.labelForGetApiKey || 'Get API Key'}</span>
                <span className={cx(provider.icon || 'i-ph:key', SMALL_ICON)} />
              </a>
            )}
          </>
        )}
      </div>
    </div>
  );
};
