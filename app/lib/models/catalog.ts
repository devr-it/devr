// @unocss-include
import type { ModelInfo, ProviderConfig, ProviderMetadata } from './types';

/*
 * The services Devr talks to, and the models it knows without asking them.
 * Each service's live list (fetched with the person's key) adds to these.
 *
 * Cloud services: Anthropic, OpenAI, Google, OpenRouter.
 * Self-hosted: Ollama, LM Studio, and any server that speaks the OpenAI API.
 */

const K = 1000;
const M = 1_000_000;

function models(provider: string, rows: [id: string, label: string, context: number, output?: number][]): ModelInfo[] {
  return rows.map(([name, label, maxTokenAllowed, maxCompletionTokens]) => ({
    name,
    label,
    provider,
    maxTokenAllowed,
    ...(maxCompletionTokens ? { maxCompletionTokens } : {}),
  }));
}

/** Where to get a key (or the app itself, for self-hosted servers) and how to word the link. */
type KeySource = { url: string; label?: string };

/** Icon for services you install and run yourself. */
const DOWNLOAD_ICON = 'i-ph:cloud-arrow-down';

function service(
  name: string,
  config: ProviderConfig,
  extra: { keys?: KeySource; icon?: string; list?: Parameters<typeof models>[1] } = {},
): ProviderMetadata {
  const entry: ProviderMetadata = { name, config, staticModels: extra.list ? models(name, extra.list) : [] };

  if (extra.keys) {
    entry.getApiKeyLink = extra.keys.url;

    if (extra.keys.label) {
      entry.labelForGetApiKey = extra.keys.label;
    }
  }

  if (extra.icon) {
    entry.icon = extra.icon;
  }

  return entry;
}

const anthropic = service(
  'Anthropic',
  { apiTokenKey: 'ANTHROPIC_API_KEY' },
  {
    keys: { url: 'https://console.anthropic.com/settings/keys' },
    list: [
      ['auto', 'Auto (picks the model per task)', 1 * M, 128 * K],
      ['claude-fable-5-2', 'Claude Fable 5.2', 1 * M, 128 * K],
      ['claude-opus-5-5', 'Claude Opus 5.5', 1 * M, 128 * K],
      ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 1 * M, 128 * K],
      ['claude-haiku-5-5', 'Claude Haiku 5.5', 1 * M, 128 * K],
      ['claude-opus-4-8', 'Claude Opus 4.8', 1 * M, 128 * K],
      ['claude-sonnet-4-6', 'Claude Sonnet 4.6', 1 * M, 128 * K],
      ['claude-haiku-4-5-20251001', 'Claude Haiku 4.5', 200 * K, 64 * K],
    ],
  },
);

const openai = service(
  'OpenAI',
  { apiTokenKey: 'OPENAI_API_KEY' },
  {
    keys: { url: 'https://platform.openai.com/api-keys' },
    list: [
      ['gpt-5.5', 'GPT-5.5', 1 * M, 128 * K],
      ['gpt-5.5-pro', 'GPT-5.5 Pro', 1 * M, 128 * K],
      ['gpt-5.4', 'GPT-5.4', 1 * M, 128 * K],
      ['gpt-5.4-pro', 'GPT-5.4 Pro', 1 * M, 128 * K],
      ['gpt-5.4-mini', 'GPT-5.4 Mini', 400 * K, 128 * K],
      ['gpt-5.4-nano', 'GPT-5.4 Nano', 400 * K, 128 * K],
      ['gpt-5.3-codex', 'GPT-5.3 Codex', 400 * K, 128 * K],
      ['gpt-4o', 'GPT-4o', 128 * K, 16 * K],
      ['gpt-4o-mini', 'GPT-4o Mini', 128 * K, 16 * K],
    ],
  },
);

const GEMINI_WINDOW = 1_048_576;
const GEMINI_REPLY = 65_536;

const google = service(
  'Google',
  { apiTokenKey: 'GOOGLE_GENERATIVE_AI_API_KEY' },
  {
    keys: { url: 'https://aistudio.google.com/app/apikey' },
    list: [
      ['gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview', GEMINI_WINDOW, GEMINI_REPLY],
      ['gemini-3.5-flash', 'Gemini 3.5 Flash', GEMINI_WINDOW, GEMINI_REPLY],
      ['gemini-3-flash-preview', 'Gemini 3 Flash Preview', GEMINI_WINDOW, GEMINI_REPLY],
      ['gemini-2.5-pro', 'Gemini 2.5 Pro', GEMINI_WINDOW, GEMINI_REPLY],
      ['gemini-2.5-flash', 'Gemini 2.5 Flash', GEMINI_WINDOW, GEMINI_REPLY],
      ['gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite', GEMINI_WINDOW, GEMINI_REPLY],
    ],
  },
);

const openRouter = service(
  'OpenRouter',
  { apiTokenKey: 'OPEN_ROUTER_API_KEY' },
  {
    keys: { url: 'https://openrouter.ai/settings/keys' },
    list: [
      ['z-ai/glm-5.3-flash', 'GLM 5.3 Flash', 1_310_720, 16_384],
      ['anthropic/claude-sonnet-4.6', 'Claude Sonnet 4.6', 200 * K],
      ['anthropic/claude-haiku-4.5', 'Claude Haiku 4.5', 200 * K],
      ['openai/gpt-4o', 'GPT-4o', 128 * K],
    ],
  },
);

const ollama = service(
  'Ollama',
  { baseUrlKey: 'OLLAMA_API_BASE_URL', baseUrl: 'http://127.0.0.1:11434' },
  { keys: { url: 'https://ollama.com/download', label: 'Download Ollama' }, icon: DOWNLOAD_ICON },
);

const lmStudio = service(
  'LMStudio',
  { baseUrlKey: 'LMSTUDIO_API_BASE_URL', baseUrl: 'http://127.0.0.1:1234' },
  { keys: { url: 'https://lmstudio.ai/', label: 'Get LM Studio' }, icon: DOWNLOAD_ICON },
);

const openAiCompatible = service('OpenAILike', {
  baseUrlKey: 'OPENAI_LIKE_API_BASE_URL',
  apiTokenKey: 'OPENAI_LIKE_API_KEY',
});

/** Every service, by name. The order is the order settings list them in. */
export const PROVIDER_METADATA = {
  Anthropic: anthropic,
  OpenAI: openai,
  Google: google,
  OpenRouter: openRouter,
  Ollama: ollama,
  LMStudio: lmStudio,
  OpenAILike: openAiCompatible,
} satisfies Record<string, ProviderMetadata>;

export type ProviderName = keyof typeof PROVIDER_METADATA;

export const PROVIDER_LIST: ProviderMetadata[] = Object.values(PROVIDER_METADATA);

export const DEFAULT_PROVIDER_NAME: string = 'OpenRouter';

/** Services that run on the person's own machine or server. */
export const SELF_HOSTED_PROVIDERS: ProviderName[] = ['OpenAILike', 'LMStudio', 'Ollama'];

export function providerMetadata(name: string | undefined): ProviderMetadata | undefined {
  return name && Object.hasOwn(PROVIDER_METADATA, name) ? PROVIDER_METADATA[name as ProviderName] : undefined;
}
