import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONNECTORS,
  allModels,
  clearModelLists,
  credentialsFor,
  findModel,
  languageModel,
  liveModels,
  parseModelList,
  providerModels,
  resolveProvider,
} from './index';
import { PROVIDER_LIST, PROVIDER_METADATA } from '~/lib/models/catalog';

afterEach(() => {
  vi.restoreAllMocks();
  clearModelLists();
});

const live = (provider: string, ...names: string[]) =>
  names.map((name) => ({ name, label: name, provider, maxTokenAllowed: 1000 }));

describe('catalog', () => {
  it('lists each service once, with unique model ids that name their service', () => {
    const names = PROVIDER_LIST.map((provider) => provider.name);
    expect(new Set(names).size).toBe(names.length);

    for (const provider of PROVIDER_LIST) {
      const ids = provider.staticModels.map((model) => model.name);
      expect(new Set(ids).size).toBe(ids.length);
      expect(provider.staticModels.every((model) => model.provider === provider.name)).toBe(true);
      expect(provider.staticModels.every((model) => model.maxTokenAllowed > 0)).toBe(true);
    }
  });

  it('falls back to the default service for an unknown name', () => {
    expect(resolveProvider('Nope').name).toBe('OpenRouter');
    expect(resolveProvider('toString').name).toBe('OpenRouter');
    expect(resolveProvider('Google').name).toBe('Google');
  });
});

describe('credentials', () => {
  it('ignores a browser-set server address on a shared server, so its key never goes elsewhere', () => {
    const access = {
      providerSettings: { OpenAILike: { baseUrl: 'https://attacker.example' } },
      serverEnv: {
        DATABASE_URL: 'postgres://db',
        OPENAI_LIKE_API_BASE_URL: 'https://models.internal-team.example/v1',
        OPENAI_LIKE_API_KEY: 'server-key',
      },
    };

    expect(credentialsFor('OpenAILike', access)).toEqual({
      apiKey: 'server-key',
      baseUrl: 'https://models.internal-team.example/v1',
    });
    expect(
      credentialsFor('Ollama', {
        providerSettings: { Ollama: { baseUrl: 'http://worker.railway.internal:8080' } },
        serverEnv: { DATABASE_URL: 'postgres://db' },
      }).baseUrl,
    ).toBe('http://127.0.0.1:11434');
  });

  it('prefers the supplied key, then the environment', () => {
    expect(
      credentialsFor('OpenAI', { apiKeys: { OpenAI: ' sk-own ' }, serverEnv: { OPENAI_API_KEY: 'sk-env' } }).apiKey,
    ).toBe('sk-own');
    expect(credentialsFor('OpenAI', { serverEnv: { OPENAI_API_KEY: 'sk-env' } }).apiKey).toBe('sk-env');
    expect(credentialsFor('OpenAI', { apiKeys: { Anthropic: 'x' } }).apiKey).toBeUndefined();
  });

  it('takes the address from settings, then the environment, then the default, without a trailing slash', () => {
    expect(credentialsFor('Ollama').baseUrl).toBe('http://127.0.0.1:11434');
    expect(credentialsFor('Ollama', { serverEnv: { OLLAMA_API_BASE_URL: 'http://gpu:11434/' } }).baseUrl).toBe(
      'http://gpu:11434',
    );
    expect(
      credentialsFor('Ollama', {
        providerSettings: { Ollama: { baseUrl: 'http://mine:1/' } },
        serverEnv: { OLLAMA_API_BASE_URL: 'http://gpu:11434' },
      }).baseUrl,
    ).toBe('http://mine:1');
  });

  it('reaches a host model server from inside Docker', () => {
    const env = { RUNNING_IN_DOCKER: 'true' };
    expect(credentialsFor('LMStudio', { serverEnv: env }).baseUrl).toBe('http://host.docker.internal:1234');
    expect(
      credentialsFor('Ollama', { serverEnv: { ...env, OLLAMA_API_BASE_URL: 'http://localhost:11434' } }).baseUrl,
    ).toBe('http://host.docker.internal:11434');
    expect(
      credentialsFor('Ollama', { serverEnv: { ...env, OLLAMA_API_BASE_URL: 'http://localhost.example:1' } }).baseUrl,
    ).toBe('http://localhost.example:1');
  });

  it('says "API key" when a cloud service has none, which the routes turn into a clear message', () => {
    expect(() => languageModel('Anthropic', 'claude-opus-5-5', {})).toThrow(/API key/);
    expect(() => languageModel('Nope', 'x', {})).toThrow(/Unknown AI service/);
  });

  it('builds a model handle when a key is present', () => {
    const model = languageModel('OpenAI', 'gpt-5.5', { apiKeys: { OpenAI: 'sk-test' } });
    expect(typeof model === 'object' && 'modelId' in model ? model.modelId : model).toBe('gpt-5.5');
  });
});

describe('model lists', () => {
  it('puts known models first, then live ones Devr did not know', async () => {
    vi.spyOn(CONNECTORS.Anthropic, 'list').mockResolvedValue(
      live('Anthropic', 'claude-zeta', 'claude-opus-5-5', 'claude-alpha'),
    );

    const list = await providerModels('Anthropic', { apiKeys: { Anthropic: 'k' } });
    const known = PROVIDER_METADATA.Anthropic.staticModels.map((model) => model.name);

    expect(list.map((model) => model.name)).toEqual([...known, 'claude-alpha', 'claude-zeta']);
  });

  it('uses the curated entry for a known model and the live one otherwise', async () => {
    vi.spyOn(CONNECTORS.Google, 'list').mockResolvedValue(live('Google', 'gemini-new', 'gemini-2.5-pro'));

    expect((await findModel('Google', 'gemini-2.5-pro'))?.maxTokenAllowed).toBe(1_048_576);
    expect((await findModel('Google', 'gemini-new'))?.maxTokenAllowed).toBe(1000);
    expect(await findModel('Google', 'missing')).toBeUndefined();
  });

  it('asks a service once per key, and again for a different key', async () => {
    const list = vi.spyOn(CONNECTORS.OpenAI, 'list').mockResolvedValue(live('OpenAI', 'gpt-x'));

    await liveModels('OpenAI', { apiKeys: { OpenAI: 'a' } });
    await liveModels('OpenAI', { apiKeys: { OpenAI: 'a' } });
    expect(list).toHaveBeenCalledTimes(1);

    await liveModels('OpenAI', { apiKeys: { OpenAI: 'b' } });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('turns a failing list into an empty one', async () => {
    vi.spyOn(CONNECTORS.OpenAI, 'list').mockRejectedValue(new Error('down'));
    expect(await liveModels('OpenAI', { apiKeys: { OpenAI: 'a' } })).toEqual([]);
  });

  it('limits the full list to chosen or enabled services', async () => {
    for (const name of Object.keys(CONNECTORS) as (keyof typeof CONNECTORS)[]) {
      vi.spyOn(CONNECTORS[name], 'list').mockResolvedValue([]);
    }

    const only = await allModels({ only: ['Google'] });
    expect(new Set(only.map((model) => model.provider))).toEqual(new Set(['Google']));

    const enabled = await allModels({ providerSettings: { OpenAI: { enabled: true }, Google: { enabled: false } } });
    expect(new Set(enabled.map((model) => model.provider))).toEqual(new Set(['OpenAI']));

    const everything = await allModels();
    expect(new Set(everything.map((model) => model.provider))).toEqual(
      new Set(['Anthropic', 'OpenAI', 'Google', 'OpenRouter']),
    );
  });
});

describe('declared models for OpenAI-compatible servers', () => {
  it('reads "id:context;id" lists', () => {
    expect(parseModelList('org/model-a:32000; model-b ;;bad:0', 'OpenAILike')).toEqual([
      { name: 'org/model-a', label: 'model-a', provider: 'OpenAILike', maxTokenAllowed: 32000 },
      { name: 'model-b', label: 'model-b', provider: 'OpenAILike', maxTokenAllowed: 8000 },
      { name: 'bad:0', label: 'bad:0', provider: 'OpenAILike', maxTokenAllowed: 8000 },
    ]);
    expect(parseModelList(undefined, 'OpenAILike')).toEqual([]);
  });

  it('falls back to them when the server has no model list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 404 })),
    );

    const models = await CONNECTORS.OpenAILike.list!({
      serverEnv: { OPENAI_LIKE_API_BASE_URL: 'http://llm.internal/v1', OPENAI_LIKE_API_MODELS: 'm1:4000' },
    });

    expect(models.map((model) => model.name)).toEqual(['m1']);
    vi.unstubAllGlobals();
  });
});
