/*
 * Shapes describing AI services and their models. Both the browser (picker,
 * settings) and the server (routing, calls) read them, so this file must not
 * pull in any provider SDK.
 */

/** How a model is identified: `name` goes to the service, `label` is shown to people. */
interface ModelIdentity {
  name: string;
  label: string;

  /** Devr's name for the service, e.g. "Anthropic". */
  provider: string;
}

/** Token budgets. The context window is always known; the reply cap only sometimes. */
interface ModelBudget {
  maxTokenAllowed: number;
  maxCompletionTokens?: number;
}

export interface ModelInfo extends ModelIdentity, ModelBudget {
  /** Set when using the model costs nothing. */
  isFree?: boolean;
}

/**
 * Where a service's settings come from: the names of the environment
 * variables holding its key (`apiTokenKey`) and address (`baseUrlKey`), plus
 * the address to fall back on (`baseUrl`).
 */
export type ProviderConfig = Partial<Record<'apiTokenKey' | 'baseUrlKey' | 'baseUrl', string>>;

/** Link (and its wording) for getting a key, or the app itself for local servers. */
type KeyHelp = Partial<Record<'getApiKeyLink' | 'labelForGetApiKey', string>>;

export interface ProviderMetadata extends KeyHelp {
  name: string;
  icon?: string;
  config: ProviderConfig;

  /** Models offered even before the service is asked for its list. */
  staticModels: ModelInfo[];
}
