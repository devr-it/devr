import { CONNECTORS } from '~/lib/.server/models';
import { PROVIDER_METADATA } from '~/lib/models/catalog';
import {
  MODEL_FAMILIES,
  ROUTED_PROVIDERS,
  autoModeOf,
  firstUsable,
  isRoutedProvider,
  type Availability,
  type AutoMode,
  type ModelFamily,
  type RoutedProvider,
  type Strength,
} from '~/lib/team/model-catalog';
import { createScopedLogger } from '~/utils/logger';

/*
 * One place that decides which model does what.
 *
 *   chooseModel(task, available, preference, signals) → { provider, model, reasoning }
 *
 * Planning, building and fixing get a strong model; side tasks (briefs,
 * titles, summaries, suggestions, classification, picking files) get a small
 * fast one. The decision uses structured signals only: the kind of task, the
 * person's choice in the picker, whether this is a first build or an approved
 * plan, and how many automatic fixes have already run. It never reads the
 * person's words for trigger phrases.
 *
 * Provider preference: Anthropic direct, then Claude through OpenRouter, then
 * OpenAI direct, then other models through OpenRouter (see MODEL_FAMILIES).
 */

const logger = createScopedLogger('routing');

type Env = Record<string, string | undefined>;

export const MAIN_TASKS = ['build', 'plan', 'fix'] as const;
export const SIDE_TASKS = [
  'brief',
  'title',
  'summary',
  'commit',
  'suggest',
  'classify',
  'test-summary',
  'context',
  'enhance',
] as const;

export type MainTask = (typeof MAIN_TASKS)[number];
export type SideTask = (typeof SIDE_TASKS)[number];
export type RouteTask = MainTask | SideTask;

export type Reasoning = 'low' | 'medium' | 'high' | 'xhigh';

export type Preference = { mode: AutoMode } | { mode: 'fixed'; provider: string; model: string };

export interface RouteSignals {
  /** The first build request of a project (a starter build counts). */
  firstBuild?: boolean;

  /** The person approved a plan and this request builds it. */
  afterPlan?: boolean;

  /** 1 for the first automatic fix of a problem, 2 for the second, and so on. */
  fixAttempt?: number;

  /** The build already recorded its plan: the remaining steps carry it out. */
  planned?: boolean;
}

export interface ModelChoice {
  provider: string;
  model: string;
  strength: Strength | 'fixed';
  reasoning: Reasoning;

  /** A short plain-language reason, for the progress line and logs. */
  reason: string;
}

/** Ids that replace the routed strong or fast model on the Anthropic family (TEAM_ROUTER_*). */
export interface RouteOverrides {
  strong?: string;
  fast?: string;
}

export function isMainTask(task: RouteTask): task is MainTask {
  return (MAIN_TASKS as readonly string[]).includes(task);
}

export function taskStrength(task: RouteTask, mode: AutoMode = 'auto'): Strength {
  if (mode === 'fast') {
    return 'fast';
  }

  return isMainTask(task) ? 'strong' : 'fast';
}

/*
 * How hard the model thinks. Planning a new app thinks hard; once the plan is
 * recorded, writing the files it lists is routine work at medium (Claude Opus
 * 5.5's own default), which cut thinking tokens on every step of a build. A
 * first fix stays at medium too (changing effort mid-conversation re-writes the
 * prompt cache); a problem that is still failing gets more thought.
 */
export function taskReasoning(task: RouteTask, mode: AutoMode | 'fixed', signals: RouteSignals = {}): Reasoning {
  if (!isMainTask(task) || mode === 'fast') {
    return 'low';
  }

  if (mode === 'quality') {
    return 'xhigh';
  }

  switch (task) {
    case 'fix':
      return (signals.fixAttempt ?? 1) >= 3 ? 'xhigh' : (signals.fixAttempt ?? 1) >= 2 ? 'high' : 'medium';
    case 'plan':
      return 'high';
    case 'build':
      return !signals.planned && (signals.firstBuild || signals.afterPlan) ? 'high' : 'medium';
  }

  return 'medium';
}

function reasonFor(task: RouteTask, strength: Strength, mode: AutoMode | 'fixed', signals: RouteSignals): string {
  if (mode === 'fixed') {
    return 'your chosen model';
  }

  if (mode === 'quality') {
    return 'best quality';
  }

  if (mode === 'fast' || strength === 'fast') {
    return isMainTask(task) ? 'fast mode' : 'quick side task';
  }

  if (task === 'fix') {
    return (signals.fixAttempt ?? 1) >= 2 ? 'still failing, thinking harder' : 'fixing a problem';
  }

  if (task === 'plan') {
    return 'planning';
  }

  if (signals.afterPlan) {
    return 'building the approved plan';
  }

  return signals.firstBuild ? 'first build' : 'building';
}

function pick(
  families: ModelFamily[],
  strength: Strength,
  available: Availability,
  overrides: RouteOverrides,
): { family: ModelFamily; model: string } | null {
  for (const family of families) {
    const model = firstUsable(family, strength, available);

    if (model) {
      const override = family.id === 'anthropic' ? overrides[strength] : undefined;
      return { family, model: override || model };
    }
  }

  return null;
}

/**
 * The model for one task. Returns null only when the workspace has none of
 * the routed services (Anthropic, OpenRouter, OpenAI) and no fixed choice.
 */
export function chooseModel(
  task: RouteTask,
  available: Availability,
  preference: Preference = { mode: 'auto' },
  signals: RouteSignals = {},
  overrides: RouteOverrides = {},
): ModelChoice | null {
  if (preference.mode === 'fixed') {
    if (isMainTask(task)) {
      return {
        provider: preference.provider,
        model: preference.model,
        strength: 'fixed',
        reasoning: taskReasoning(task, 'fixed', signals),
        reason: reasonFor(task, 'fast', 'fixed', signals),
      };
    }

    // Side tasks stay on the chosen service when it has a fast model.
    const sameService = MODEL_FAMILIES.filter((family) => family.provider === preference.provider);
    const fast = pick(sameService, 'fast', available, overrides) ?? pick(MODEL_FAMILIES, 'fast', available, overrides);

    if (fast) {
      return {
        provider: fast.family.provider,
        model: fast.model,
        strength: 'fast',
        reasoning: 'low',
        reason: reasonFor(task, 'fast', 'auto', signals),
      };
    }

    return {
      provider: preference.provider,
      model: preference.model,
      strength: 'fixed',
      reasoning: 'low',
      reason: 'your chosen model',
    };
  }

  const mode = preference.mode;
  const strength = taskStrength(task, mode);
  const other: Strength = strength === 'strong' ? 'fast' : 'strong';
  const chosen = pick(MODEL_FAMILIES, strength, available, overrides);

  // A service with only one kind of model still beats having none.
  const fallback = chosen ? null : pick(MODEL_FAMILIES, other, available, overrides);
  const result = chosen ?? fallback;

  if (!result) {
    return null;
  }

  return {
    provider: result.family.provider,
    model: result.model,
    strength: chosen ? strength : other,
    reasoning: taskReasoning(task, mode, signals),
    reason: reasonFor(task, strength, mode, signals),
  };
}

/**
 * Reads the picker choice from a request's model and provider: "auto",
 * "auto-quality" and "auto-fast" route; anything else is a fixed model.
 */
export function preferenceFrom(model: string | undefined, provider: string | undefined): Preference {
  const mode = autoModeOf(model);

  if (mode || !model || !provider) {
    return { mode: mode ?? 'auto' };
  }

  return { mode: 'fixed', provider, model };
}

/* ---------- what the workspace can use ---------- */

const TOKEN_KEYS: Record<RoutedProvider, string> = {
  Anthropic: PROVIDER_METADATA.Anthropic.config.apiTokenKey ?? 'ANTHROPIC_API_KEY',
  OpenRouter: PROVIDER_METADATA.OpenRouter.config.apiTokenKey ?? 'OPEN_ROUTER_API_KEY',
  OpenAI: PROVIDER_METADATA.OpenAI.config.apiTokenKey ?? 'OPENAI_API_KEY',
};

function usableValue(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('your_') && !value.endsWith('_here');
}

/** The routed services with a key, from saved workspace keys, the environment or the person's own keys. */
export function configuredProviders(env: Env, apiKeys?: Record<string, string>): RoutedProvider[] {
  return ROUTED_PROVIDERS.filter(
    (provider) => usableValue(apiKeys?.[provider]) || usableValue(env[TOKEN_KEYS[provider]]),
  );
}

const LIST_TTL_MS = 10 * 60_000;
const LIST_RETRY_MS = 60_000;
const listCache = new Map<string, { at: number; ttl: number; ids: string[] }>();

async function cachedList(key: string, load: () => Promise<string[]>): Promise<string[]> {
  const cached = listCache.get(key);

  if (cached && Date.now() - cached.at < cached.ttl) {
    return cached.ids;
  }

  try {
    const ids = await load();
    listCache.set(key, { at: Date.now(), ttl: ids.length ? LIST_TTL_MS : LIST_RETRY_MS, ids });

    return ids;
  } catch (error) {
    logger.warn(
      `Could not list ${key.split(':')[0]} models; using known ids`,
      error instanceof Error ? error.message : '',
    );
    listCache.set(key, { at: Date.now(), ttl: LIST_RETRY_MS, ids: [] });

    return [];
  }
}

/** Test hook. */
export function clearModelListCache() {
  listCache.clear();
}

function anthropicKey(env: Env, apiKeys?: Record<string, string>) {
  return apiKeys?.Anthropic || env.ANTHROPIC_API_KEY || '';
}

async function listAnthropic(env: Env, apiKeys?: Record<string, string>): Promise<string[]> {
  const key = anthropicKey(env, apiKeys);

  if (!key) {
    return [];
  }

  // A short fingerprint, so the key itself is never a map key.
  return cachedList(`Anthropic:${key.length}:${key.slice(-6)}`, async () => {
    const base = (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1').replace(/\/+$/, '');

    const response = await fetch(`${base}/models?limit=1000`, {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(2500),
    });

    if (!response.ok) {
      throw new Error(`models ${response.status}`);
    }

    const body = (await response.json()) as { data?: { id?: string }[] };

    return (body.data ?? []).map((model) => model.id).filter((id): id is string => Boolean(id));
  });
}

/** OpenRouter's model list is public; one list serves every workspace. */
async function listOpenRouter(): Promise<string[]> {
  return cachedList('OpenRouter', async () => {
    const models = await Promise.race([
      CONNECTORS.OpenRouter.list!({}),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000)),
    ]);

    return models.map((model) => model.name);
  });
}

/** Model ids for the Anthropic family the key can call (empty: unknown). */
export async function availableAnthropicModels(env: Env, apiKeys?: Record<string, string>): Promise<Set<string>> {
  return new Set(await listAnthropic(env, apiKeys));
}

export async function workspaceAvailability(env: Env, apiKeys?: Record<string, string>): Promise<Availability> {
  const providers = configuredProviders(env, apiKeys);

  const [anthropic, openRouter] = await Promise.all([
    providers.includes('Anthropic') ? listAnthropic(env, apiKeys) : Promise.resolve([]),
    providers.includes('OpenRouter') ? listOpenRouter() : Promise.resolve([]),
  ]);

  return { providers, models: { Anthropic: anthropic, OpenRouter: openRouter } };
}

export function routeOverrides(env: Env): RouteOverrides {
  return {
    strong: env.TEAM_ROUTER_DEEP_MODEL || undefined,
    fast: env.TEAM_ROUTER_FAST_MODEL || undefined,
  };
}

/**
 * For one-shot calls outside the chat (briefs, suggestions, templates, the
 * design studio): the model and provider to use for `task`, given what the
 * person picked. Falls back to their pick when nothing routes.
 */
export async function resolveTaskModel(
  task: RouteTask,
  picked: { model: string; provider: string },
  env: Env | undefined,
  apiKeys?: Record<string, string>,
): Promise<{ model: string; provider: string; reasoning: Reasoning }> {
  const source = env ?? {};
  const preference = preferenceFrom(picked.model, picked.provider);

  // A fixed model on a service Devr doesn't route (Google, Mistral…) stays as picked for every task.
  if (preference.mode === 'fixed' && !isRoutedProvider(picked.provider)) {
    return { ...picked, reasoning: taskReasoning(task, 'fixed') };
  }

  const available = await workspaceAvailability(source, apiKeys);
  const choice = chooseModel(task, available, preference, {}, routeOverrides(source));

  if (!choice) {
    return { ...picked, reasoning: 'low' };
  }

  logger.debug(`${task}: ${choice.provider}/${choice.model} (${choice.reason})`);

  return { model: choice.model, provider: choice.provider, reasoning: choice.reasoning };
}

/** Process env plus the Worker's env (saved workspace keys are merged into the latter). */
export function routingEnv(cloudflareEnv: unknown): Env {
  return {
    ...(typeof process !== 'undefined' ? (process.env as Env) : {}),
    ...((cloudflareEnv ?? {}) as Env),
  };
}
