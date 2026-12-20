import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'mcp_settings';

type Route = (init?: RequestInit) => Response | Promise<Response>;

function memoryStorage() {
  const data = new Map<string, string>();

  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

let storage: ReturnType<typeof memoryStorage>;
let routes: Record<string, Route>;
let fetchMock: ReturnType<typeof vi.fn>;

const json = (body: unknown, status = 200) => Response.json(body, { status });

async function freshStore() {
  vi.resetModules();
  return (await import('./mcp')).useMCPStore;
}

beforeEach(() => {
  storage = memoryStorage();
  routes = {};
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const route = routes[key];

    if (!route) {
      throw new Error(`unexpected ${key}`);
    }

    return route(init);
  });
  vi.stubGlobal('window', {});
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useMCPStore.initialize', () => {
  it('saves the defaults on a first visit to a single-person install', async () => {
    routes['GET /api/mcp-update-config'] = () => json({ managed: false });

    const store = await freshStore();
    await store.getState().initialize();

    expect(store.getState().isInitialized).toBe(true);
    expect(JSON.parse(storage.getItem(KEY)!)).toMatchObject({ webSearchEnabled: true, maxLLMSteps: 5 });
  });

  it('restores saved settings over the defaults and connects the saved servers', async () => {
    const server = { type: 'sse', url: 'https://mcp.example.com' };
    storage.setItem(KEY, JSON.stringify({ mcpConfig: { mcpServers: { docs: server } }, toolEnabled: { a: false } }));
    routes['GET /api/mcp-update-config'] = () => json({}, 404);

    routes['POST /api/mcp-update-config'] = (init) => {
      expect(JSON.parse(String(init?.body))).toEqual({ mcpServers: { docs: server } });
      return json({ docs: { status: 'available', tools: {} } });
    };

    const store = await freshStore();
    await store.getState().initialize();

    const { settings, serverTools } = store.getState();
    expect(settings.toolEnabled).toEqual({ a: false });
    expect(settings.connectorEnabled).toEqual({ browserUseCloud: false });
    expect(serverTools).toHaveProperty('docs');
  });

  it('reports unreadable saved settings and still finishes', async () => {
    storage.setItem(KEY, '{broken');
    routes['GET /api/mcp-update-config'] = () => json({ managed: false });

    const store = await freshStore();
    await store.getState().initialize();

    expect(store.getState().error).toMatch(/Error parsing saved mcp config/);
    expect(store.getState().isInitialized).toBe(true);
  });

  it('keeps saved settings when connecting them fails', async () => {
    storage.setItem(KEY, JSON.stringify({ webSearchEnabled: false }));
    routes['GET /api/mcp-update-config'] = () => json({ managed: false });
    routes['POST /api/mcp-update-config'] = () => json({ error: 'bad url' }, 400);

    const store = await freshStore();
    await store.getState().initialize();

    expect(store.getState().settings.webSearchEnabled).toBe(false);
    expect(store.getState().error).toContain('bad url');
  });

  it('uses the workspace list in team mode with the member’s own switches', async () => {
    storage.setItem(KEY, JSON.stringify({ webSearchEnabled: false, mcpConfig: { mcpServers: { mine: {} } } }));
    routes['GET /api/mcp-update-config'] = () =>
      json({ managed: true, canEdit: false, mcpConfig: { mcpServers: { shared: { url: 'x' } } } });

    const store = await freshStore();
    await store.getState().initialize();

    const state = store.getState();
    expect(state.managed).toBe(true);
    expect(state.canEdit).toBe(false);
    expect(Object.keys(state.settings.mcpConfig.mcpServers)).toEqual(['shared']);
    expect(state.settings.webSearchEnabled).toBe(false);
  });

  it('runs once', async () => {
    routes['GET /api/mcp-update-config'] = () => json({ managed: false });

    const store = await freshStore();
    await store.getState().initialize();
    await store.getState().initialize();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('useMCPStore changes', () => {
  it('remembers switches in the browser', async () => {
    const store = await freshStore();

    store.getState().setWebSearchEnabled(false);
    store.getState().setConnectorEnabled('browserUseCloud', true);
    store.getState().setToolEnabled('search', false);

    const saved = JSON.parse(storage.getItem(KEY)!);
    expect(saved).toMatchObject({
      webSearchEnabled: false,
      connectorEnabled: { browserUseCloud: true },
      toolEnabled: { search: false },
    });
    expect(store.getState().settings).toEqual(saved);
  });

  it('sends the switched-off list only to a team server', async () => {
    const bodies: unknown[] = [];
    routes['GET /api/mcp-update-config'] = () => json({ managed: true, canEdit: true });

    routes['POST /api/mcp-update-config'] = (init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return json({});
    };

    const store = await freshStore();
    await store.getState().initialize();

    const next = { ...store.getState().settings, disabledServers: { off: { url: 'y' } as never } };
    await store.getState().updateSettings(next);

    expect(bodies[0]).toEqual({ mcpServers: {}, disabledServers: { off: { url: 'y' } } });
    expect(store.getState().settings).toBe(next);
    expect(store.getState().isUpdatingConfig).toBe(false);
  });

  it('keeps the old settings and rethrows when the server refuses an update', async () => {
    routes['POST /api/mcp-update-config'] = () => json({ error: 'nope' }, 500);

    const store = await freshStore();
    const before = store.getState().settings;

    await expect(store.getState().updateSettings({ ...before, maxLLMSteps: 9 })).rejects.toThrow('nope');
    expect(store.getState().settings).toBe(before);
    expect(store.getState().isUpdatingConfig).toBe(false);
  });

  it('ignores an update while another is running', async () => {
    let finish: (response: Response) => void = () => undefined;
    routes['POST /api/mcp-update-config'] = () => new Promise<Response>((resolve) => (finish = resolve));

    const store = await freshStore();
    const settings = store.getState().settings;
    const first = store.getState().updateSettings(settings);
    await store.getState().updateSettings({ ...settings, maxLLMSteps: 2 });
    finish(json({}));
    await first;

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes server status', async () => {
    routes['GET /api/mcp-check'] = () => json({ docs: { status: 'unavailable', error: 'down' } });

    const store = await freshStore();
    await store.getState().checkServersAvailabilities();
    expect(store.getState().serverTools).toHaveProperty('docs');

    routes['GET /api/mcp-check'] = () => json({}, 503);
    await expect(store.getState().checkServersAvailabilities()).rejects.toThrow('503');
  });
});

it('shares connector discovery across concurrent initializations', async () => {
  routes['GET /api/mcp-update-config'] = () => json({ managed: false });

  const store = await freshStore();
  await Promise.all([store.getState().initialize(), store.getState().initialize()]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(store.getState().isInitialized).toBe(true);
});
