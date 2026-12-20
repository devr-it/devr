import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getProviderSettingsFromCookie } from '~/lib/api/cookies';

async function load() {
  vi.resetModules();
  return await import('./providers');
}

describe('provider store', () => {
  beforeEach(() => {
    localStorage.clear();
    document.cookie = 'providers=; Max-Age=0; path=/';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts with every provider switched off', async () => {
    const { providersStore } = await load();
    const configs = Object.values(providersStore.get());

    expect(configs.length).toBeGreaterThan(3);
    expect(configs.every((config) => config.settings.enabled === false)).toBe(true);
  });

  it('saves changes to localStorage and to the cookie the server reads', async () => {
    const { updateProviderSettings, PROVIDER_SETTINGS_KEY } = await load();

    updateProviderSettings('OpenAILike', { enabled: true, baseUrl: 'http://localhost:8080' });
    updateProviderSettings('OpenAILike', { enabled: false });

    const expected = { enabled: false, baseUrl: 'http://localhost:8080' };
    expect(JSON.parse(localStorage.getItem(PROVIDER_SETTINGS_KEY)!).OpenAILike).toEqual(expected);
    expect(getProviderSettingsFromCookie(document.cookie).OpenAILike).toMatchObject(expected);
  });

  it('reads saved settings in either shape', async () => {
    localStorage.setItem(
      'provider_settings',
      JSON.stringify({ Ollama: { enabled: true }, LMStudio: { name: 'LMStudio', settings: { enabled: true } } }),
    );

    const { providersStore } = await load();

    expect(providersStore.get().Ollama.settings.enabled).toBe(true);
    expect(providersStore.get().LMStudio.settings.enabled).toBe(true);
    expect(providersStore.get().OpenAI.settings.enabled).toBe(false);
  });

  it('ignores unknown providers and damaged storage', async () => {
    const store = await load();
    store.updateProviderSettings('NotAProvider', { enabled: true });
    expect(store.providersStore.get().NotAProvider).toBeUndefined();

    localStorage.setItem('provider_settings', '{broken');
    expect(Object.keys((await load()).providersStore.get()).length).toBeGreaterThan(3);
  });

  it('switches on exactly the team providers in team mode', async () => {
    const { providersStore, refreshTeamDefaults, teamDefaultsStore } = await load();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ teamMode: true, providers: ['Anthropic'], defaultProvider: 'Anthropic', defaultModel: 'auto' }),
      ),
    );
    await refreshTeamDefaults();

    const enabled = Object.values(providersStore.get())
      .filter((config) => config.settings.enabled)
      .map((config) => config.name);

    expect(enabled).toEqual(['Anthropic']);
    expect(teamDefaultsStore.get()).toEqual({
      providers: ['Anthropic'],
      defaultProvider: 'Anthropic',
      defaultModel: 'auto',
      platformKeysOnly: false,
    });
  });

  it('marks a Devr Cloud server as running AI itself, even before its platform keys are set', async () => {
    const { refreshTeamDefaults, teamDefaultsStore } = await load();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ teamMode: true, providers: [], platformKeysOnly: true })),
    );
    await refreshTeamDefaults();

    expect(teamDefaultsStore.get()).toMatchObject({ providers: [], platformKeysOnly: true });
  });

  it('leaves a Community server with no team providers alone', async () => {
    const { refreshTeamDefaults, teamDefaultsStore } = await load();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ teamMode: true, providers: [], platformKeysOnly: false })),
    );
    await refreshTeamDefaults();

    expect(teamDefaultsStore.get()).toBeNull();
  });
});
