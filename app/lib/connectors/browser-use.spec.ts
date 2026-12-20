import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  settings: { mcpConfig: { mcpServers: {} as Record<string, unknown> } } as any,
  serverTools: {} as Record<string, unknown>,
  updateSettings: vi.fn(),
  setConnectorEnabled: vi.fn(),
}));

vi.mock('~/lib/stores/integrations/mcp', () => ({ useMCPStore: { getState: () => store } }));

import { BROWSER_USE_SERVER, connectBrowserUse, disconnectBrowserUse, savedBrowserUseKey } from './browser-use';

beforeEach(() => {
  vi.clearAllMocks();
  store.settings = { mcpConfig: { mcpServers: {} } };
  store.serverTools = {};
  store.updateSettings.mockImplementation(async (settings: any) => {
    store.settings = settings;
  });
});

describe('Browser Use connector', () => {
  it('checks the key before saving anything', async () => {
    await expect(connectBrowserUse('')).rejects.toThrow('Paste your Browser Use API key');
    await expect(connectBrowserUse('sk-wrong')).rejects.toThrow('start with "bu_"');
    expect(store.updateSettings).not.toHaveBeenCalled();
  });

  it('saves the key as a header on the Browser Use server and reports its tools', async () => {
    store.updateSettings.mockImplementation(async (settings: any) => {
      store.settings = settings;
      store.serverTools = { [BROWSER_USE_SERVER]: { status: 'available', tools: { browse: {}, extract: {} } } };
    });

    await expect(connectBrowserUse('  bu_key ')).resolves.toBe(2);
    expect(store.settings.mcpConfig.mcpServers[BROWSER_USE_SERVER]).toEqual({
      type: 'streamable-http',
      url: 'https://api.browser-use.com/v3/mcp',
      headers: { 'X-Browser-Use-API-Key': 'bu_key' },
    });
    expect(savedBrowserUseKey()).toBe('bu_key');
  });

  it('puts the previous settings back when the key does not work', async () => {
    const before = store.settings;

    await expect(connectBrowserUse('bu_bad')).rejects.toThrow('nothing was turned on');
    expect(store.updateSettings).toHaveBeenLastCalledWith(before);
    expect(store.settings.mcpConfig.mcpServers[BROWSER_USE_SERVER]).toBeUndefined();
  });

  it('reuses the saved key when none is entered', async () => {
    store.settings = {
      mcpConfig: { mcpServers: { [BROWSER_USE_SERVER]: { headers: { 'X-Browser-Use-API-Key': 'bu_saved' } } } },
    };
    store.updateSettings.mockImplementation(async (settings: any) => {
      store.settings = settings;
      store.serverTools = { [BROWSER_USE_SERVER]: { status: 'available', tools: {} } };
    });

    await connectBrowserUse();
    expect(savedBrowserUseKey()).toBe('bu_saved');
  });

  it('removes the server and switches the connector off on disconnect', async () => {
    store.settings = { mcpConfig: { mcpServers: { [BROWSER_USE_SERVER]: {}, other: { url: 'x' } } } };

    await disconnectBrowserUse();

    expect(store.settings.mcpConfig.mcpServers).toEqual({ other: { url: 'x' } });
    expect(store.setConnectorEnabled).toHaveBeenCalledWith('browserUseCloud', false);
  });
});
