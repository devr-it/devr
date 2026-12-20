import { APIKeyManager } from './APIKeyManager';
import { ModelSelector } from './ModelSelector';
import type { ModelInfo } from '~/lib/models/types';
import { LOCAL_PROVIDERS } from '~/lib/stores/integrations/providers';
import type { ProviderInfo } from '~/types/model';

interface ModelSettingsPanelProps {
  hidden: boolean;
  model?: string;
  provider?: ProviderInfo;
  providerList: ProviderInfo[];
  modelList: ModelInfo[];
  isModelLoading?: string;
  setModel?(model: string): void;
  setProvider?(provider: ProviderInfo): void;

  /** Personal keys by service name. */
  apiKeys: Record<string, string>;
  onApiKeysChange(service: string, key: string): void;

  /** Services the workspace pays for; their keys are not the person's to set. */
  teamProviders?: readonly string[];

  /** False in Devr Cloud: AI runs on the platform's keys, so there is no key to type. */
  personalKeys?: boolean;
}

/** Whether the chosen service still needs a key typed by this person. */
function wantsPersonalKey(service: ProviderInfo | undefined, panel: ModelSettingsPanelProps): service is ProviderInfo {
  if (!service || panel.personalKeys === false || panel.providerList.length === 0) {
    return false;
  }

  const paidByTeam = panel.teamProviders?.includes(service.name) ?? false;
  const runsLocally = LOCAL_PROVIDERS.includes(service.name);

  return !paidByTeam && !runsLocally;
}

/**
 * "More settings" under the model menu: pick any service and model, and type
 * an API key for services that need one (not local runtimes, not services
 * the team already provides, and never in Devr Cloud).
 */
export function ModelSettingsPanel(panel: ModelSettingsPanelProps) {
  const service = panel.provider;
  const { apiKeys, onApiKeysChange } = panel;

  return (
    <div className={panel.hidden ? 'hidden' : ''}>
      <ModelSelector
        key={service?.name}
        provider={service}
        providerList={panel.providerList}
        model={panel.model}
        modelList={panel.modelList}
        modelLoading={panel.isModelLoading}
        setProvider={panel.setProvider}
        setModel={panel.setModel}
        apiKeys={apiKeys}
      />
      {wantsPersonalKey(service, panel) ? (
        <APIKeyManager
          provider={service}
          apiKey={apiKeys[service.name] ?? ''}
          setApiKey={(typed) => onApiKeysChange(service.name, typed)}
        />
      ) : null}
    </div>
  );
}
