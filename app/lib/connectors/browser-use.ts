import { useMCPStore } from '~/lib/stores/mcp';

/*
 * Browser Use runs hosted browsers the AI can steer through real websites.
 * Devr talks to it as a remote MCP server; the person's key rides along as a
 * request header and lives with the rest of the connector settings locally.
 */

export const BROWSER_USE_SERVER = 'browser-use-cloud';
export const BROWSER_USE_URL = 'https://api.browser-use.com/v3/mcp';
export const BROWSER_USE_KEY_HEADER = 'X-Browser-Use-API-Key';
export const BROWSER_USE_KEYS_PAGE = 'https://cloud.browser-use.com/settings';

const KEY_PREFIX = 'bu_';

type McpSettings = ReturnType<typeof useMCPStore.getState>['settings'];
type ServerMap = McpSettings['mcpConfig']['mcpServers'];

const mcp = () => useMCPStore.getState();

/** The same settings with a different server list. */
function withServers(settings: McpSettings, servers: ServerMap): McpSettings {
  return { ...settings, mcpConfig: { ...settings.mcpConfig, mcpServers: servers } };
}

export function savedBrowserUseKey(): string {
  const entry = mcp().settings.mcpConfig.mcpServers[BROWSER_USE_SERVER];

  if (!entry || !('headers' in entry)) {
    return '';
  }

  return entry.headers?.[BROWSER_USE_KEY_HEADER] ?? '';
}

/** A message describing what is wrong with the key, or null when it looks usable. */
export function checkBrowserUseKey(key: string): string | null {
  if (key.length === 0) {
    return 'Enter a Browser Use API key to enable this connector.';
  }

  return key.startsWith(KEY_PREFIX) ? null : `Browser Use API keys start with "${KEY_PREFIX}".`;
}

/**
 * Stores the key and connects to the server. Resolves with the number of tools
 * it offers; if it does not come up, the earlier settings are restored.
 */
export async function connectBrowserUse(enteredKey = ''): Promise<number> {
  const key = enteredKey.trim() || savedBrowserUseKey();
  const complaint = checkBrowserUseKey(key);

  if (complaint) {
    throw new Error(complaint);
  }

  const { settings: before, updateSettings } = mcp();

  const remote = {
    type: 'streamable-http' as const,
    url: BROWSER_USE_URL,
    headers: { [BROWSER_USE_KEY_HEADER]: key },
  };

  await updateSettings(withServers(before, { ...before.mcpConfig.mcpServers, [BROWSER_USE_SERVER]: remote }));

  const status = mcp().serverTools[BROWSER_USE_SERVER];

  if (status?.status === 'available') {
    return Object.keys(status.tools).length;
  }

  await updateSettings(before);
  throw new Error('Browser Use could not validate this API key. The connector is still off.');
}

export async function disconnectBrowserUse() {
  const { settings, updateSettings, setConnectorEnabled } = mcp();
  const remaining = { ...settings.mcpConfig.mcpServers };

  delete remaining[BROWSER_USE_SERVER];

  await updateSettings(withServers(settings, remaining));
  setConnectorEnabled('browserUseCloud', false);
}
