import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAIN_TASKS,
  SIDE_TASKS,
  chooseModel,
  clearModelListCache,
  configuredProviders,
  preferenceFrom,
  resolveTaskModel,
  taskReasoning,
  workspaceAvailability,
  type RouteTask,
} from './routing';
import { CONNECTORS } from '~/lib/.server/models';
import { pickerGroups, type Availability } from '~/lib/team/model-catalog';

const only = (...providers: string[]): Availability => ({ providers });

const OPENROUTER_LIVE = [
  'anthropic/claude-opus-5.5',
  'anthropic/claude-sonnet-5.5',
  'anthropic/claude-haiku-5.5',
  'openai/gpt-5.5',
  'openai/gpt-5.4-mini',
  'z-ai/glm-5.3-flash',
];

afterEach(() => {
  vi.restoreAllMocks();
  clearModelListCache();
});

describe('chooseModel: task strength', () => {
  it.each(MAIN_TASKS)('gives "%s" the strong model', (task) => {
    expect(chooseModel(task, only('Anthropic'))).toMatchObject({
      provider: 'Anthropic',
      model: 'claude-opus-5-5',
      strength: 'strong',
    });
  });

  it.each(SIDE_TASKS)('gives side task "%s" the small fast model at low effort', (task) => {
    expect(chooseModel(task, only('Anthropic'))).toMatchObject({
      provider: 'Anthropic',
      model: 'claude-haiku-5-5',
      strength: 'fast',
      reasoning: 'low',
    });
  });
});

describe('chooseModel: whatever keys the workspace has', () => {
  const table: [string, Availability, RouteTask, string, string][] = [
    ['only Anthropic, build', only('Anthropic'), 'build', 'Anthropic', 'claude-opus-5-5'],
    ['only Anthropic, title', only('Anthropic'), 'title', 'Anthropic', 'claude-haiku-5-5'],
    ['only OpenAI, build', only('OpenAI'), 'build', 'OpenAI', 'gpt-5.5'],
    ['only OpenAI, summary', only('OpenAI'), 'summary', 'OpenAI', 'gpt-5.4-mini'],
    [
      'only OpenRouter (live list), build',
      { providers: ['OpenRouter'], models: { OpenRouter: OPENROUTER_LIVE } },
      'build',
      'OpenRouter',
      'anthropic/claude-opus-5.5',
    ],
    [
      'only OpenRouter (live list), brief',
      { providers: ['OpenRouter'], models: { OpenRouter: OPENROUTER_LIVE } },
      'brief',
      'OpenRouter',
      'anthropic/claude-haiku-5.5',
    ],
    [
      'Anthropic and OpenRouter: direct Anthropic wins',
      only('OpenRouter', 'Anthropic'),
      'fix',
      'Anthropic',
      'claude-opus-5-5',
    ],
    [
      'OpenRouter Claude beats OpenAI direct',
      { providers: ['OpenAI', 'OpenRouter'], models: { OpenRouter: OPENROUTER_LIVE } },
      'build',
      'OpenRouter',
      'anthropic/claude-opus-5.5',
    ],
    ['all three: Anthropic direct', only('OpenAI', 'OpenRouter', 'Anthropic'), 'plan', 'Anthropic', 'claude-opus-5-5'],
  ];

  it.each(table)('%s', (_name, available, task, provider, model) => {
    expect(chooseModel(task, available)).toMatchObject({ provider, model });
  });

  it('returns null when none of the routed services has a key', () => {
    expect(chooseModel('build', only())).toBeNull();
    expect(chooseModel('title', only('Google'))).toBeNull();
  });

  it('never uses an OpenRouter id the live list does not show', () => {
    const live = ['openai/gpt-5.5', 'openai/gpt-4o-mini'];
    const available: Availability = { providers: ['OpenRouter'], models: { OpenRouter: live } };

    expect(chooseModel('build', available)).toMatchObject({ provider: 'OpenRouter', model: 'openai/gpt-5.5' });
    expect(chooseModel('title', available)).toMatchObject({ provider: 'OpenRouter', model: 'openai/gpt-4o-mini' });
  });

  it('without a live list, uses only ids from the provider static list', () => {
    const strong = chooseModel('build', only('OpenRouter'));
    const fast = chooseModel('title', only('OpenRouter'));

    expect(strong).toMatchObject({ provider: 'OpenRouter', model: 'anthropic/claude-sonnet-4.6' });
    expect(fast).toMatchObject({ provider: 'OpenRouter', model: 'anthropic/claude-haiku-4.5' });
  });

  it('skips models the Anthropic key cannot call', () => {
    const available: Availability = {
      providers: ['Anthropic'],
      models: { Anthropic: ['claude-opus-4-8', 'claude-haiku-4-5-20251001'] },
    };

    expect(chooseModel('build', available)?.model).toBe('claude-opus-4-8');
    expect(chooseModel('title', available)?.model).toBe('claude-haiku-4-5-20251001');
  });

  it('falls back to the other strength when a service has only one kind of model', () => {
    const available: Availability = {
      providers: ['OpenRouter'],
      models: { OpenRouter: ['anthropic/claude-opus-5.5'] },
    };

    expect(chooseModel('title', available)).toMatchObject({ model: 'anthropic/claude-opus-5.5', strength: 'strong' });
  });

  it('applies TEAM_ROUTER overrides to the Anthropic family only', () => {
    const overrides = { strong: 'claude-sonnet-5-5', fast: 'claude-sonnet-5-5' };

    expect(chooseModel('build', only('Anthropic'), { mode: 'auto' }, {}, overrides)?.model).toBe('claude-sonnet-5-5');
    expect(chooseModel('build', only('OpenAI'), { mode: 'auto' }, {}, overrides)?.model).toBe('gpt-5.5');
  });
});

describe('chooseModel: the person’s choice in the picker', () => {
  it('Best quality: strong model, thinking hardest; side tasks stay fast', () => {
    expect(chooseModel('build', only('Anthropic'), { mode: 'quality' })).toMatchObject({
      model: 'claude-opus-5-5',
      reasoning: 'xhigh',
    });
    expect(chooseModel('title', only('Anthropic'), { mode: 'quality' })?.model).toBe('claude-haiku-5-5');
  });

  it('Fast: the fast model for everything', () => {
    for (const task of [...MAIN_TASKS, ...SIDE_TASKS]) {
      expect(chooseModel(task, only('OpenAI'), { mode: 'fast' })).toMatchObject({
        model: 'gpt-5.4-mini',
        reasoning: 'low',
      });
    }
  });

  it('a fixed model builds; side tasks use a fast model on the same service', () => {
    const preference = { mode: 'fixed' as const, provider: 'OpenAI', model: 'gpt-5.4' };
    const available = only('Anthropic', 'OpenAI');

    expect(chooseModel('build', available, preference)).toMatchObject({
      provider: 'OpenAI',
      model: 'gpt-5.4',
      strength: 'fixed',
    });
    expect(chooseModel('summary', available, preference)).toMatchObject({ provider: 'OpenAI', model: 'gpt-5.4-mini' });
  });

  it('a fixed model on an unrouted service keeps building with it', () => {
    const preference = { mode: 'fixed' as const, provider: 'Google', model: 'gemini-2.5-pro' };

    expect(chooseModel('build', only(), preference)).toMatchObject({ provider: 'Google', model: 'gemini-2.5-pro' });
    expect(chooseModel('title', only(), preference)).toMatchObject({ provider: 'Google', model: 'gemini-2.5-pro' });
  });

  it('reads the picker values', () => {
    expect(preferenceFrom('auto', 'Anthropic')).toEqual({ mode: 'auto' });
    expect(preferenceFrom('auto-quality', 'OpenAI')).toEqual({ mode: 'quality' });
    expect(preferenceFrom('auto-fast', undefined)).toEqual({ mode: 'fast' });
    expect(preferenceFrom(undefined, undefined)).toEqual({ mode: 'auto' });
    expect(preferenceFrom('gpt-5.5', 'OpenAI')).toEqual({ mode: 'fixed', provider: 'OpenAI', model: 'gpt-5.5' });
  });
});

describe('thinking effort from structured signals', () => {
  it('rises for first builds, approved plans and repeated fixes', () => {
    expect(taskReasoning('build', 'auto')).toBe('medium');
    expect(taskReasoning('build', 'auto', { firstBuild: true })).toBe('high');
    expect(taskReasoning('build', 'auto', { afterPlan: true })).toBe('high');
    expect(taskReasoning('plan', 'auto')).toBe('high');
    expect(taskReasoning('build', 'auto', { firstBuild: true, planned: true })).toBe('medium');
    expect(taskReasoning('build', 'auto', { afterPlan: true, planned: true })).toBe('medium');
    expect(taskReasoning('fix', 'auto', { fixAttempt: 1 })).toBe('medium');
    expect(taskReasoning('fix', 'auto', { fixAttempt: 2 })).toBe('high');
    expect(taskReasoning('fix', 'auto', { fixAttempt: 3 })).toBe('xhigh');
    expect(taskReasoning('brief', 'auto')).toBe('low');
    expect(taskReasoning('build', 'fast')).toBe('low');
  });

  it('explains the choice in plain words', () => {
    expect(chooseModel('fix', only('Anthropic'), { mode: 'auto' }, { fixAttempt: 3 })?.reason).toBe(
      'still failing, thinking harder',
    );
    expect(chooseModel('build', only('Anthropic'), { mode: 'auto' }, { afterPlan: true })?.reason).toBe(
      'building the approved plan',
    );
  });
});

describe('what the workspace can use', () => {
  it('counts saved/env keys and the person’s own keys, ignoring placeholders', () => {
    expect(configuredProviders({ OPEN_ROUTER_API_KEY: 'sk-or-1' })).toEqual(['OpenRouter']);
    expect(configuredProviders({ ANTHROPIC_API_KEY: 'your_key_here' })).toEqual([]);
    expect(configuredProviders({}, { OpenAI: 'sk-1', Google: 'x' })).toEqual(['OpenAI']);
    expect(configuredProviders({ ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'b', OPEN_ROUTER_API_KEY: 'c' })).toEqual([
      'Anthropic',
      'OpenRouter',
      'OpenAI',
    ]);
  });

  it('reads OpenRouter’s live list once and caches it', async () => {
    const list = vi
      .spyOn(CONNECTORS.OpenRouter, 'list')
      .mockResolvedValue(
        OPENROUTER_LIVE.map((name) => ({ name, label: name, provider: 'OpenRouter', maxTokenAllowed: 1 })),
      );

    const first = await workspaceAvailability({ OPEN_ROUTER_API_KEY: 'sk-or-1' });
    const second = await workspaceAvailability({ OPEN_ROUTER_API_KEY: 'sk-or-1' });

    expect(first.models?.OpenRouter).toEqual(OPENROUTER_LIVE);
    expect(second.models?.OpenRouter).toEqual(OPENROUTER_LIVE);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('routes a one-shot side task across services', async () => {
    vi.spyOn(CONNECTORS.OpenRouter, 'list').mockResolvedValue(
      OPENROUTER_LIVE.map((name) => ({ name, label: name, provider: 'OpenRouter', maxTokenAllowed: 1 })),
    );

    await expect(
      resolveTaskModel('brief', { model: 'auto', provider: 'Anthropic' }, { OPEN_ROUTER_API_KEY: 'sk-or-1' }),
    ).resolves.toEqual({ provider: 'OpenRouter', model: 'anthropic/claude-haiku-5.5', reasoning: 'low' });

    // An explicit pick on a service Devr doesn't route is left alone.
    await expect(
      resolveTaskModel('brief', { model: 'gemini-2.5-pro', provider: 'Google' }, { OPEN_ROUTER_API_KEY: 'sk-or-1' }),
    ).resolves.toMatchObject({ provider: 'Google', model: 'gemini-2.5-pro' });
  });
});

describe('picker list', () => {
  it('shows only usable models, grouped by service in preference order', () => {
    const groups = pickerGroups({
      providers: ['OpenAI', 'OpenRouter', 'Anthropic'],
      models: { OpenRouter: OPENROUTER_LIVE },
    });

    expect(groups.map((group) => group.provider)).toEqual(['Anthropic', 'OpenRouter', 'OpenAI']);
    expect(groups[0].models.map((item) => item.label)).toEqual([
      'Claude Opus 5.5',
      'Claude Sonnet 5.5',
      'Claude Haiku 5.5',
    ]);
    expect(groups[1].models.map((item) => item.model)).toEqual([
      'anthropic/claude-opus-5.5',
      'anthropic/claude-sonnet-5.5',
      'anthropic/claude-haiku-5.5',
      'openai/gpt-5.5',
      'openai/gpt-5.4-mini',
    ]);
    expect(groups[2].models.map((item) => item.label)).toEqual(['GPT-5.5', 'GPT-5.4', 'GPT-5.4 Mini']);
  });

  it('is empty without keys', () => {
    expect(pickerGroups(only())).toEqual([]);
  });
});
