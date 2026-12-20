import { vi, it, expect, describe, beforeEach } from 'vitest';

type ToolState = { status: string; tools?: Record<string, unknown> };

const h = vi.hoisted(() => {
  const state = {
    storedGithub: undefined as { token: string } | undefined,
    settings: { mcpConfig: { mcpServers: {} as Record<string, unknown> } },
    serverTools: {} as Record<string, ToolState>,
  };

  return {
    state,
    connectGh: vi.fn(async (_token: string) => undefined),
    saveSettings: vi.fn(async (_next: unknown) => undefined),
  };
});

vi.mock('~/lib/github/connection', () => ({
  connectGitHub: h.connectGh,
  githubConnection: { get: () => h.state.storedGithub },
}));

vi.mock('~/lib/stores/integrations/mcp', () => {
  const getState = () => ({
    settings: h.state.settings,
    serverTools: h.state.serverTools,
    updateSettings: h.saveSettings,
  });

  return { useMCPStore: { getState } };
});

const { activateConnector } = await import('./connectorActivation');

function resetFakes() {
  h.connectGh.mockReset();
  h.connectGh.mockImplementation(async () => undefined);
  h.saveSettings.mockReset();
  h.saveSettings.mockImplementation(async () => undefined);
  h.state.storedGithub = undefined;
  h.state.settings = { mcpConfig: { mcpServers: {} } };
  h.state.serverTools = {};
}

describe('activateConnector / GitHub', () => {
  beforeEach(resetFakes);

  it('asks for a token when nothing was typed and none is stored', async () => {
    await expect(activateConnector('github')).rejects.toThrow(/Paste a GitHub token/);
    await expect(activateConnector('github', '    ')).rejects.toThrow(/Paste a GitHub token/);
    expect(h.connectGh).not.toHaveBeenCalled();
  });

  it('trims a typed token before handing it over', async () => {
    await activateConnector('github', '\tghp_typed_value  ');
    expect(h.connectGh).toHaveBeenCalledTimes(1);
    expect(h.connectGh.mock.calls[0][0]).toBe('ghp_typed_value');
  });

  it('falls back to the token already kept in this browser', async () => {
    h.state.storedGithub = { token: 'ghp_kept_earlier' };
    await activateConnector('github');
    expect(h.connectGh.mock.calls.at(-1)?.[0]).toBe('ghp_kept_earlier');
  });

  it('prefers a freshly typed token over the stored one', async () => {
    h.state.storedGithub = { token: 'ghp_kept_earlier' };
    await activateConnector('github', 'ghp_brand_new');
    expect(h.connectGh.mock.calls.at(-1)?.[0]).toBe('ghp_brand_new');
  });

  it('surfaces the error GitHub gives for a rejected token', async () => {
    h.connectGh.mockRejectedValueOnce(new Error('token was refused upstream'));
    await expect(activateConnector('github', 'ghp_rejected')).rejects.toThrow('token was refused upstream');
  });
});

describe('activateConnector / Browser Use', () => {
  beforeEach(resetFakes);

  it('requires a key', async () => {
    await expect(activateConnector('browserUseCloud')).rejects.toThrow(/Paste your Browser Use API key/);
    expect(h.saveSettings).not.toHaveBeenCalled();
  });

  it('rejects keys without the expected prefix and leaves settings alone', async () => {
    await expect(activateConnector('browserUseCloud', 'sk-wrong-shape')).rejects.toThrow('start with "bu_"');
    expect(h.saveSettings).not.toHaveBeenCalled();
  });

  it('restores the earlier settings when the server never becomes available', async () => {
    const before = h.state.settings;
    await expect(activateConnector('browserUseCloud', 'bu_unknown_to_server')).rejects.toThrow(/nothing was turned on/);
    expect(h.saveSettings).toHaveBeenCalledTimes(2);
    expect(h.saveSettings.mock.calls[1][0]).toBe(before);
  });

  it('writes the key as a header on the saved server entry', async () => {
    h.state.serverTools = {};
    await activateConnector('browserUseCloud', 'bu_header_check').catch(() => undefined);

    const first = h.saveSettings.mock.calls[0][0] as {
      mcpConfig: { mcpServers: Record<string, { headers?: Record<string, string> }> };
    };

    const entries = Object.values(first.mcpConfig.mcpServers);
    expect(entries).toHaveLength(1);
    expect(Object.values(entries[0].headers ?? {})).toContain('bu_header_check');
  });

  it('keeps the new settings once its tools report in', async () => {
    h.saveSettings.mockImplementation(async () => {
      h.state.serverTools = { 'browser-use-cloud': { status: 'available', tools: { open_page: {} } } };
    });

    await expect(activateConnector('browserUseCloud', 'bu_accepted_key')).resolves.toBeUndefined();
    expect(h.saveSettings).toHaveBeenCalledOnce();
  });
});
