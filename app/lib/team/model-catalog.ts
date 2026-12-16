import { PROVIDER_METADATA } from '~/lib/models/catalog';

/*
 * The models Devr routes between, shared by the server router
 * (app/lib/.server/llm/routing.ts) and the model picker in the prompt box.
 *
 * Only three services take part in routing: Anthropic, OpenRouter and OpenAI.
 * A workspace may have any mix of them. Every id below comes from a provider's
 * static model list or is only used once the provider's live model list shows
 * it, so Devr never sends a model id a service doesn't offer.
 */

export const AUTO_MODEL = 'auto';
export const AUTO_QUALITY_MODEL = 'auto-quality';
export const AUTO_FAST_MODEL = 'auto-fast';

export type AutoMode = 'auto' | 'quality' | 'fast';

const AUTO_MODES: Record<string, AutoMode> = {
  [AUTO_MODEL]: 'auto',
  [AUTO_QUALITY_MODEL]: 'quality',
  [AUTO_FAST_MODEL]: 'fast',
};

/** 'auto', 'auto-quality' and 'auto-fast' are choices, not model ids. */
export function autoModeOf(model: string | undefined | null): AutoMode | null {
  return model ? (AUTO_MODES[model] ?? null) : null;
}

export const ROUTED_PROVIDERS = ['Anthropic', 'OpenRouter', 'OpenAI'] as const;
export type RoutedProvider = (typeof ROUTED_PROVIDERS)[number];

export function isRoutedProvider(name: unknown): name is RoutedProvider {
  return typeof name === 'string' && (ROUTED_PROVIDERS as readonly string[]).includes(name);
}

/** How the person should read each service in the picker and in settings. */
export const PROVIDER_FRIENDLY: Record<RoutedProvider, { name: string; blurb: string }> = {
  OpenRouter: { name: 'OpenRouter', blurb: 'One key, every major model' },
  Anthropic: { name: 'Anthropic', blurb: 'Claude, straight from Anthropic' },
  OpenAI: { name: 'OpenAI', blurb: 'GPT, straight from OpenAI' },
};

/**
 * A family is one service's way to reach a set of models, with a strong
 * model for planning, building and fixing and a small fast one for side
 * tasks. Lists are best first. Families are tried in this order, which is the
 * provider preference: Anthropic direct, Claude through OpenRouter, OpenAI
 * direct, then other models through OpenRouter.
 */
export interface ModelFamily {
  id: 'anthropic' | 'openrouter-claude' | 'openai' | 'openrouter-other';
  provider: RoutedProvider;
  strong: string[];
  fast: string[];
}

export const MODEL_FAMILIES: ModelFamily[] = [
  {
    id: 'anthropic',
    provider: 'Anthropic',
    strong: ['claude-opus-5-5', 'claude-opus-4-8', 'claude-sonnet-5-5', 'claude-sonnet-4-6'],
    fast: ['claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-5-5'],
  },
  {
    id: 'openrouter-claude',
    provider: 'OpenRouter',

    // OpenRouter ids; the newer ones are used only when OpenRouter's model list includes them.
    strong: [
      'anthropic/claude-opus-5.5',
      'anthropic/claude-opus-4.8',
      'anthropic/claude-sonnet-5.5',
      'anthropic/claude-sonnet-4.6',
      'anthropic/claude-3.5-sonnet',
    ],
    fast: ['anthropic/claude-haiku-5.5', 'anthropic/claude-haiku-4.5'],
  },
  {
    id: 'openai',
    provider: 'OpenAI',
    strong: ['gpt-5.5', 'gpt-5.4', 'gpt-4o'],
    fast: ['gpt-5.4-mini', 'gpt-4o-mini', 'gpt-5.4-nano'],
  },
  {
    id: 'openrouter-other',
    provider: 'OpenRouter',
    strong: ['openai/gpt-5.5', 'openai/gpt-5.4', 'openai/gpt-4o'],
    fast: ['openai/gpt-5.4-mini', 'openai/gpt-4o-mini', 'z-ai/glm-5.3-flash'],
  },
];

/**
 * What the workspace can use. `providers` are the services with a key.
 * `models` holds a service's live model list when it is known; without one,
 * only ids in the service's static list count as usable.
 */
export interface Availability {
  providers: string[];
  models?: Partial<Record<string, string[]>>;
}

const STATIC_IDS: Record<RoutedProvider, Set<string>> = {
  Anthropic: new Set(PROVIDER_METADATA.Anthropic.staticModels.map((model) => model.name)),
  OpenRouter: new Set(PROVIDER_METADATA.OpenRouter.staticModels.map((model) => model.name)),
  OpenAI: new Set(PROVIDER_METADATA.OpenAI.staticModels.map((model) => model.name)),
};

export function isUsable(provider: RoutedProvider, model: string, available: Availability): boolean {
  if (!available.providers.includes(provider)) {
    return false;
  }

  const live = available.models?.[provider];

  if (live && live.length > 0) {
    return live.includes(model);
  }

  return STATIC_IDS[provider].has(model);
}

export type Strength = 'strong' | 'fast';

export function firstUsable(family: ModelFamily, strength: Strength, available: Availability): string | undefined {
  return family[strength].find((model) => isUsable(family.provider, model, available));
}

/* ---------- friendly names ---------- */

const CLAUDE = /^(?:anthropic\/)?claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?:-\d{6,})?$/;
const GPT = /^(?:openai\/)?gpt-(\d+(?:\.\d+)?|4o)(?:-(mini|nano|pro|codex))?$/;

/** "claude-opus-5-5" → "Claude Opus 5.5", "openai/gpt-5.4-mini" → "GPT-5.4 Mini". */
export function friendlyModelName(id: string, fallback?: string): string {
  const claude = id.match(CLAUDE);

  if (claude) {
    const [, family, major, minor] = claude;
    return `Claude ${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ''}`;
  }

  const gpt = id.match(GPT);

  if (gpt) {
    const [, version, variant] = gpt;
    return `GPT-${version}${variant ? ` ${variant[0].toUpperCase()}${variant.slice(1)}` : ''}`;
  }

  return (fallback ?? id).replace(/\s*[-(].*$/, '').trim() || id;
}

/** One plain sentence about what a model is good for, for the picker. */
export function modelHint(id: string): string {
  if (/haiku|mini|nano|flash/.test(id)) {
    return 'Fast and low cost';
  }

  if (/sonnet|gpt-5\.4$/.test(id)) {
    return 'Strong and quicker';
  }

  return 'Most capable';
}

/* ---------- the picker ---------- */

export interface PickerModel {
  provider: RoutedProvider;
  model: string;
  label: string;
  hint: string;
}

export interface PickerGroup {
  provider: RoutedProvider;
  label: string;
  models: PickerModel[];
}

/**
 * The short list of named models for the prompt box: per service, the best
 * strong model and the best fast one of each family that service offers,
 * plus the next-best strong model, all only when the workspace can use them.
 */
export function pickerGroups(available: Availability): PickerGroup[] {
  const groups = new Map<RoutedProvider, PickerModel[]>();

  for (const family of MODEL_FAMILIES) {
    const usable = (strength: Strength) =>
      family[strength].filter((model) => isUsable(family.provider, model, available));

    const strong = usable('strong');
    const fast = usable('fast');
    const picks = [strong[0], strong.find((model) => model !== strong[0] && /sonnet|gpt-5\.4$/.test(model)), fast[0]];

    const list = groups.get(family.provider) ?? [];

    for (const model of picks) {
      if (model && !list.some((item) => item.model === model)) {
        list.push({ provider: family.provider, model, label: friendlyModelName(model), hint: modelHint(model) });
      }
    }

    groups.set(family.provider, list);
  }

  return ROUTED_PROVIDERS.map((provider) => ({
    provider,
    label: PROVIDER_FRIENDLY[provider].name,
    models: groups.get(provider) ?? [],
  })).filter((group) => group.models.length > 0);
}
