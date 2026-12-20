import type { LanguageModel } from 'ai';
import { credentialsFor, type ModelAccess } from './access';
import { CONNECTORS } from './connectors';
import { DEFAULT_PROVIDER_NAME, PROVIDER_LIST, providerMetadata, type ProviderName } from '~/lib/models/catalog';
import type { ModelInfo, ProviderMetadata } from '~/lib/models/types';
import { createScopedLogger } from '~/utils/logger';

export { credentialsFor, environmentValue, type ModelAccess } from './access';
export { CONNECTORS, parseModelList, type Connector } from './connectors';

const logger = createScopedLogger('models');

/** The named service, or the default one when the name is unknown. */
export function resolveProvider(name: string | undefined): ProviderMetadata {
  return providerMetadata(name) ?? providerMetadata(DEFAULT_PROVIDER_NAME)!;
}

export function isKnownProvider(name: string | undefined): name is ProviderName {
  return Boolean(providerMetadata(name));
}

/** A model handle for one call. Throws "Missing API key …" when there is no key. */
export function languageModel(provider: string, model: string, access: ModelAccess = {}): LanguageModel {
  if (!isKnownProvider(provider)) {
    throw new Error(`Unknown AI service "${provider}".`);
  }

  return CONNECTORS[provider].model(model, access);
}

/* ---------- live lists, cached per service and credentials ---------- */

const LIVE_TTL_MS = 10 * 60_000;
const EMPTY_TTL_MS = 30_000;
const live = new Map<string, { at: number; ttl: number; models: Promise<ModelInfo[]> }>();

/** A short fingerprint so the cache never holds a key itself. */
function fingerprint(value: string): string {
  let hash = 0x811c9dc5;

  for (let i = 0; i < value.length; i++) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193);
  }

  return (hash >>> 0).toString(36);
}

function cacheKey(provider: ProviderName, access: ModelAccess): string {
  const { apiKey, baseUrl } = credentialsFor(provider, access);
  const declared = access.providerSettings?.[provider]?.OPENAI_LIKE_API_MODELS ?? '';

  return `${provider}|${fingerprint(`${apiKey ?? ''}|${baseUrl ?? ''}|${declared}`)}`;
}

/** The service's own list of models (empty when it has none or can't be reached). */
export async function liveModels(provider: string, access: ModelAccess = {}): Promise<ModelInfo[]> {
  if (!isKnownProvider(provider) || !CONNECTORS[provider].list) {
    return [];
  }

  const key = cacheKey(provider, access);
  const hit = live.get(key);

  if (hit && Date.now() - hit.at < hit.ttl) {
    return hit.models;
  }

  const entry = { at: Date.now(), ttl: LIVE_TTL_MS, models: Promise.resolve<ModelInfo[]>([]) };

  entry.models = Promise.resolve()
    .then(() => CONNECTORS[provider].list!(access))
    .catch((error: unknown) => {
      logger.debug(`No live model list from ${provider}: ${error instanceof Error ? error.message : String(error)}`);
      return [] as ModelInfo[];
    })
    .then((models) => {
      if (models.length === 0) {
        entry.ttl = EMPTY_TTL_MS;
      }

      return models;
    });

  live.set(key, entry);

  return entry.models;
}

/** Forget every cached list (tests, and after keys change). */
export function clearModelLists() {
  live.clear();
}

/** Known models first (their limits are curated), then live ones Devr didn't know. */
function merge(known: ModelInfo[], fetched: ModelInfo[]): ModelInfo[] {
  const names = new Set(known.map((model) => model.name));
  const extra = fetched.filter((model) => !names.has(model.name)).sort((a, b) => a.name.localeCompare(b.name));

  return [...known, ...extra];
}

/** Every model one service offers this person. */
export async function providerModels(provider: string, access: ModelAccess = {}): Promise<ModelInfo[]> {
  const meta = providerMetadata(provider);
  return meta ? merge(meta.staticModels, await liveModels(meta.name, access)) : [];
}

/**
 * Models across services. With `only`, just those services; otherwise, when
 * the person has saved provider settings, just the ones they turned on.
 */
export async function allModels(access: ModelAccess & { only?: string[] } = {}): Promise<ModelInfo[]> {
  const settings = access.providerSettings ?? {};

  const chosen = PROVIDER_LIST.filter((provider) => {
    if (access.only) {
      return access.only.includes(provider.name);
    }

    return Object.keys(settings).length === 0 || Boolean(settings[provider.name]?.enabled);
  });

  const lists = await Promise.all(chosen.map((provider) => providerModels(provider.name, access)));

  return lists.flat();
}

/** One model's details: the curated entry when Devr knows it, else the service's live list. */
export async function findModel(
  provider: string,
  model: string,
  access: ModelAccess = {},
): Promise<ModelInfo | undefined> {
  const meta = providerMetadata(provider);

  if (!meta) {
    return undefined;
  }

  return (
    meta.staticModels.find((entry) => entry.name === model) ??
    (await liveModels(meta.name, access)).find((entry) => entry.name === model)
  );
}
