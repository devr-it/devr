import type { ProviderMetadata } from '~/lib/models/types';

/**
 * A provider as the browser sees it: its name, icon, key link and models, but
 * not the server-side environment variable names in `config`.
 */
export type ProviderInfo = Omit<ProviderMetadata, 'config'>;

/** What a person can change about one provider in settings. */
export interface IProviderSetting {
  enabled?: boolean;

  /** Server address for self-hosted or OpenAI-compatible services. */
  baseUrl?: string;

  /** Model list for an OpenAI-compatible server, in `id:context` pairs. */
  OPENAI_LIKE_API_MODELS?: string;
}

/** A provider together with the person's saved settings for it. */
export type IProviderConfig = ProviderInfo & { settings: IProviderSetting };
