/*
 * The model and provider a new chat starts with, worked out from what the
 * person picked last time (cookies) and whether the one-time move to Auto
 * routing has happened yet (localStorage).
 */

export const AUTO_MIGRATION_KEY = 'devr_auto_model_v1';

export interface StartingModel {
  model: string;
  providerName?: string;

  /** True when this start performs the one-time move to Auto and should record it. */
  migrateToAuto: boolean;
}

export function startingModel(options: {
  savedModel?: string;
  savedProvider?: string;
  migrated: boolean;
  autoModel: string;
}): StartingModel {
  const { savedModel, savedProvider, migrated, autoModel } = options;

  /*
   * People who picked an Anthropic model before routing existed move to Auto
   * once; they can pick a fixed model again afterwards.
   */
  if (!migrated && (!savedProvider || savedProvider === 'Anthropic')) {
    return { model: autoModel, providerName: 'Anthropic', migrateToAuto: true };
  }

  return { model: savedModel || autoModel, providerName: savedProvider, migrateToAuto: false };
}

/** Finds a provider by name in the active list first, then in the full catalogue. */
export function findProvider<T extends { name: string }>(
  name: string | undefined,
  active: readonly T[],
  all: readonly T[],
): T | undefined {
  if (!name) {
    return undefined;
  }

  return active.find((item) => item.name === name) ?? all.find((item) => item.name === name);
}

/** Parses the apiKeys cookie; a damaged cookie reads as no keys rather than crashing the chat. */
export function parseApiKeys(raw: string | undefined): Record<string, string> {
  if (!raw) {
    return {};
  }

  try {
    const parsed = JSON.parse(raw) as unknown;

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}

/** Replaces one provider's models in the list, keeping everyone else's. */
export function replaceProviderModels<T extends { provider: string }>(
  current: readonly T[],
  providerName: string,
  next: readonly T[],
): T[] {
  return [...current.filter((model) => model.provider !== providerName), ...next];
}
