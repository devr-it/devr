import * as anthropicSdk from '@ai-sdk/anthropic';
import * as googleSdk from '@ai-sdk/google';
import * as openAiSdk from '@ai-sdk/openai';
import * as openRouterSdk from '@openrouter/ai-sdk-provider';
import * as ai from 'ai';
import * as ollamaSdk from 'ollama-ai-provider-v2';
import { credentialsFor, environmentValue, missingKey, type ModelAccess } from './access';
import { type ProviderName } from '~/lib/models/catalog';
import type { ModelInfo } from '~/lib/models/types';
import { MODEL_FAMILIES, autoModeOf } from '~/lib/team/model-catalog';
import { priceFromPerToken, registerModelPrices, type ModelPrice } from '~/lib/team/model-prices';

/**
 * How Devr reaches one service: build a model handle for a call, and (where
 * the service has one) read its live model list. Lists never throw: an
 * unreachable service or a missing key gives an empty list.
 */
export interface Connector {
  model(id: string, access: ModelAccess): ai.LanguageModel;
  list?(access: ModelAccess): Promise<ModelInfo[]>;
}

const LIST_TIMEOUT_MS = 5000;

/** The Anthropic API revision the model list is read with. */
const ANTHROPIC_API_VERSION = '2023-06-01';

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** One model row for the picker; `output` is left out when the service does not say. */
function listed(provider: ProviderName, name: string, label: string, context: number, output?: number): ModelInfo {
  const row: ModelInfo = { name, label, provider, maxTokenAllowed: context };

  if (output) {
    row.maxCompletionTokens = output;
  }

  return row;
}

async function getJson<T>(url: string, headers: Record<string, string> = {}): Promise<T | null> {
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

function needKey(provider: ProviderName, access: ModelAccess): string {
  const { apiKey } = credentialsFor(provider, access);

  if (!apiKey) {
    throw missingKey(provider);
  }

  return apiKey;
}

function contextLabel(tokens: number): string {
  return tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1000)}k`;
}

/* ---------- Anthropic ---------- */

interface AnthropicModel {
  id: string;
  type?: string;
  display_name?: string;
  max_input_tokens?: number;
  max_tokens?: number;
}

const anthropic: Connector = {
  model(id, access) {
    const client = anthropicSdk.createAnthropic({ apiKey: needKey('Anthropic', access) });

    /* "auto" reaching here means the router was skipped; use the strongest Claude. */
    const resolved = autoModeOf(id)
      ? environmentValue(access.serverEnv, 'TEAM_ROUTER_DEEP_MODEL') || MODEL_FAMILIES[0].strong[0]
      : id;

    return client(resolved);
  },

  async list(access) {
    const { apiKey } = credentialsFor('Anthropic', access);

    if (!apiKey) {
      return [];
    }

    const body = await getJson<{ data?: AnthropicModel[] }>('https://api.anthropic.com/v1/models?limit=1000', {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_API_VERSION,
    });

    return (body?.data ?? [])
      .filter((entry) => entry.id && (entry.type ?? 'model') === 'model')
      .map((entry) =>
        listed(
          'Anthropic',
          entry.id,
          entry.display_name ?? entry.id,
          entry.max_input_tokens ?? 200_000,
          entry.max_tokens ?? 64_000,
        ),
      );
  },
};

/* ---------- OpenAI ---------- */

const OPENAI_CHAT = /^(gpt-|o\d|chatgpt-|codex-)/;
const OPENAI_NOT_CHAT = /(audio|realtime|transcribe|tts|image|search|embedding|moderation)/;

function openAiLimits(id: string): { context: number; output: number } {
  if (/^gpt-5\.[4-9]|^gpt-[6-9]/.test(id)) {
    return id.includes('mini') || id.includes('nano')
      ? { context: 400_000, output: 128_000 }
      : { context: 1_000_000, output: 128_000 };
  }

  if (id.startsWith('gpt-5') || id.includes('codex')) {
    return { context: 400_000, output: 128_000 };
  }

  if (/^o\d/.test(id)) {
    return { context: 200_000, output: 100_000 };
  }

  return { context: 128_000, output: 16_384 };
}

const openai: Connector = {
  model(id, access) {
    const client = openAiSdk.createOpenAI({ apiKey: needKey('OpenAI', access) });

    /* Codex models answer only on the Responses API. */
    return id.includes('codex') ? client.responses(id) : client.chat(id);
  },

  async list(access) {
    const { apiKey } = credentialsFor('OpenAI', access);

    if (!apiKey) {
      return [];
    }

    const body = await getJson<{ data?: { id: string }[] }>('https://api.openai.com/v1/models', bearer(apiKey));

    const chatIds = (body?.data ?? [])
      .map((entry) => entry.id)
      .filter((id) => OPENAI_CHAT.test(id) && !OPENAI_NOT_CHAT.test(id));

    return chatIds.map((id) => {
      const limits = openAiLimits(id);
      return listed('OpenAI', id, id, limits.context, limits.output);
    });
  },
};

/* ---------- Google ---------- */

interface GoogleModel {
  name: string;
  displayName?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods?: string[];
}

const google: Connector = {
  model(id, access) {
    return googleSdk.createGoogleGenerativeAI({ apiKey: needKey('Google', access) })(id);
  },

  async list(access) {
    const { apiKey } = credentialsFor('Google', access);

    if (!apiKey) {
      return [];
    }

    const body = await getJson<{ models?: GoogleModel[] }>(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',
      { 'x-goog-api-key': apiKey },
    );

    return (body?.models ?? [])
      .filter(
        (model) =>
          (model.supportedGenerationMethods ?? ['generateContent']).includes('generateContent') &&
          (model.outputTokenLimit ?? 0) >= 8192,
      )
      .map((entry) => {
        const context = Math.min(entry.inputTokenLimit ?? 1_048_576, 2_000_000);
        const id = entry.name.replace(/^models\//, '');
        const label = `${entry.displayName ?? entry.name} (${contextLabel(context)} context)`;

        return listed('Google', id, label, context, Math.min(entry.outputTokenLimit ?? 8192, 128_000));
      });
  },
};

/* ---------- OpenRouter ---------- */

/** Per-token prices arrive as numbers or decimal strings. */
type TokenPrice = number | string;

/** One row of OpenRouter's public model list (only the fields used here). */
type OpenRouterListing = {
  id: string;
  name: string;
  context_length?: number;
  architecture?: { output_modalities?: Array<string> };
  top_provider?: { max_completion_tokens?: number | null };
  pricing?: {
    prompt: TokenPrice;
    completion: TokenPrice;
    input_cache_read?: TokenPrice;
    input_cache_write?: TokenPrice;
  };
};

function perMillion(value: number | string | undefined): string {
  return `$${(Number(value ?? 0) * 1_000_000).toFixed(2)}`;
}

const openRouter: Connector = {
  model(id, access) {
    return openRouterSdk.createOpenRouter({ apiKey: needKey('OpenRouter', access) }).chat(id);
  },

  /* The list is public, so it needs no key. It also feeds the price table. */
  async list() {
    const body = await getJson<{ data?: OpenRouterListing[] }>('https://openrouter.ai/api/v1/models');
    const rows = body?.data ?? [];
    const prices: Record<string, ModelPrice> = {};

    for (const model of rows) {
      const price = model.pricing ? priceFromPerToken(model.pricing) : null;

      if (price) {
        prices[model.id] = price;
      }
    }

    registerModelPrices('OpenRouter', prices);

    return rows
      .filter((model) => model.architecture?.output_modalities?.includes('text') ?? true)
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((entry) => {
        const context = Math.min(entry.context_length || 32_000, 2_000_000);
        const inPrice = entry.pricing?.prompt;
        const outPrice = entry.pricing?.completion;
        const label = `${entry.name} - in:${perMillion(inPrice)} out:${perMillion(outPrice)} - context ${contextLabel(context)}`;

        const row = listed(
          'OpenRouter',
          entry.id,
          label,
          context,
          entry.top_provider?.max_completion_tokens ?? undefined,
        );

        if (Number(inPrice ?? 1) === 0 && Number(outPrice ?? 1) === 0) {
          row.isFree = true;
        }

        return row;
      });
  },
};

/* ---------- self-hosted servers ---------- */

const LOCAL_CONTEXT = 8000;

function serverAddress(provider: ProviderName, access: ModelAccess): string {
  const { baseUrl } = credentialsFor(provider, access);

  if (!baseUrl) {
    throw new Error(`No server address set for ${provider}.`);
  }

  return baseUrl;
}

/** Ollama's context length; its own default is too short for building apps. */
function ollamaContext(access: ModelAccess): number {
  const fromEnv = Number(environmentValue(access.serverEnv, 'DEFAULT_NUM_CTX'));
  const usable = Number.isSafeInteger(fromEnv) && fromEnv > 0;

  return usable ? fromEnv : 64 * 1024;
}

/** Ollama's own options object from the call's provider options, or an empty one. */
function ollamaOptions(own: Record<string, unknown> | undefined): Record<string, unknown> {
  const options = own?.options;
  return options && typeof options === 'object' && !Array.isArray(options) ? (options as Record<string, unknown>) : {};
}

const ollama: Connector = {
  model(id, access) {
    const client = ollamaSdk.createOllama({ baseURL: `${serverAddress('Ollama', access)}/api` });
    const numCtx = ollamaContext(access);

    // Every call gets a context length (num_ctx) unless the caller already set one.
    const withContextLength: ai.LanguageModelMiddleware = {
      specificationVersion: 'v4',
      transformParams: async ({ params }) => {
        const own = params.providerOptions?.ollama;
        const ollamaSettings = { ...own, options: { num_ctx: numCtx, ...ollamaOptions(own) } };

        return { ...params, providerOptions: { ...params.providerOptions, ollama: ollamaSettings } };
      },
    };

    return ai.wrapLanguageModel({ model: client.chat(id), middleware: withContextLength });
  },

  async list(access) {
    const body = await getJson<{ models?: { name: string; details?: { parameter_size?: string } }[] }>(
      `${serverAddress('Ollama', access)}/api/tags`,
    );

    return (body?.models ?? []).map((entry) => {
      const size = entry.details?.parameter_size;
      return listed('Ollama', entry.name, size ? `${entry.name} (${size})` : entry.name, LOCAL_CONTEXT);
    });
  },
};

const lmStudio: Connector = {
  model(id, access) {
    return openAiSdk.createOpenAI({ baseURL: `${serverAddress('LMStudio', access)}/v1`, apiKey: 'lm-studio' }).chat(id);
  },

  async list(access) {
    const body = await getJson<{ data?: { id: string }[] }>(`${serverAddress('LMStudio', access)}/v1/models`);

    return (body?.data ?? []).map(({ id }) => listed('LMStudio', id, id, LOCAL_CONTEXT));
  },
};

/**
 * "model-a:32000;org/model-b" → models with their context sizes, for servers
 * that don't list their models.
 */
export function parseModelList(value: string | undefined, provider: string): ModelInfo[] {
  return (value ?? '')
    .split(';')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const cut = entry.lastIndexOf(':');
      const limit = cut > 0 ? Number(entry.slice(cut + 1)) : NaN;
      const name = Number.isSafeInteger(limit) && limit > 0 ? entry.slice(0, cut).trim() : entry;

      return {
        name,
        label: name.split('/').pop() || name,
        provider,
        maxTokenAllowed: Number.isSafeInteger(limit) && limit > 0 ? limit : LOCAL_CONTEXT,
      };
    })
    .filter((model) => model.name);
}

const openAiCompatible: Connector = {
  model(id, access) {
    const { baseUrl, apiKey } = credentialsFor('OpenAILike', access);

    if (!baseUrl) {
      throw new Error('No server address set for the OpenAI-compatible service.');
    }

    return openAiSdk.createOpenAI({ baseURL: baseUrl, apiKey: apiKey ?? '' }).chat(id);
  },

  async list(access) {
    const { baseUrl, apiKey } = credentialsFor('OpenAILike', access);

    if (!baseUrl) {
      return [];
    }

    const body = await getJson<{ data?: { id: string }[] }>(`${baseUrl}/models`, apiKey ? bearer(apiKey) : {});

    if (body?.data?.length) {
      return body.data.map(({ id }) => listed('OpenAILike', id, id, LOCAL_CONTEXT));
    }

    const declared =
      environmentValue(access.serverEnv, 'OPENAI_LIKE_API_MODELS') ||
      access.providerSettings?.OpenAILike?.OPENAI_LIKE_API_MODELS;

    return parseModelList(declared, 'OpenAILike');
  },
};

/** One connector per service. Methods are looked up at call time, so tests can replace them. */
export const CONNECTORS: Record<ProviderName, Connector> = {
  Anthropic: anthropic,
  OpenAI: openai,
  Google: google,
  OpenRouter: openRouter,
  Ollama: ollama,
  LMStudio: lmStudio,
  OpenAILike: openAiCompatible,
};
