import type { MCPServer, MCPServerConfig, MCPServerTools } from '~/lib/services/mcpService';

/*
 * Custom connectors are remote MCP servers someone adds by name and address
 * (the same kind Claude.ai and ChatGPT call "custom connectors"). This module
 * maps the simple form in Settings onto the MCP server config the rest of the
 * app already uses, so no one has to write JSON.
 *
 * A connector that is switched off keeps its details in `disabledServers`, so
 * it is not connected or offered to the AI until it is switched back on.
 */

/** Servers that belong to a built-in connector and are managed by its own switch. */
export const BUILT_IN_SERVER_KEYS = ['browser-use-cloud'];

export const CONNECTOR_NAME_MAX_LENGTH = 60;
export const DEFAULT_AUTH_HEADER = 'Authorization';

export interface CustomConnectorForm {
  name: string;
  url: string;

  /** Header that carries the token; Authorization unless the service says otherwise. */
  authHeader: string;
  token: string;
}

export type CustomConnectorErrors = Partial<Record<keyof CustomConnectorForm, string>>;

export interface ConnectorServerSettings {
  mcpConfig: { mcpServers: Record<string, MCPServerConfig> };
  disabledServers: Record<string, MCPServerConfig>;
}

export type CustomConnectorStatus = 'connected' | 'unavailable' | 'checking' | 'off';

export interface CustomConnectorRow {
  name: string;

  /** Where it connects: the address, or the command for servers that run on the Devr server. */
  address: string;
  enabled: boolean;
  editable: boolean;
  status: CustomConnectorStatus;
  toolCount: number;
  error?: string;
}

export const EMPTY_CONNECTOR_FORM: CustomConnectorForm = {
  name: '',
  url: '',
  authHeader: DEFAULT_AUTH_HEADER,
  token: '',
};

function sameName(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function isRemoteConfig(config: MCPServerConfig): config is Extract<MCPServerConfig, { url: string }> {
  return config.type === 'sse' || config.type === 'streamable-http';
}

/** Returns an error message for the address, or null when it can be used. */
export function validateConnectorUrl(value: string): string | null {
  const trimmed = value.trim();

  if (!trimmed) {
    return 'Enter the server address.';
  }

  let url: URL;

  try {
    url = new URL(trimmed);
  } catch {
    return 'Enter a full address, such as https://example.com/mcp.';
  }

  if (url.protocol !== 'https:') {
    return 'Use a secure address that starts with https://.';
  }

  if (url.username || url.password) {
    return 'Put sign-in details under Advanced, not in the address.';
  }

  return null;
}

/**
 * Checks the form. `existingNames` are the connectors already saved; when
 * editing, `editingName` is the connector being changed so it may keep its name.
 */
export function validateConnectorForm(
  form: CustomConnectorForm,
  existingNames: string[],
  editingName?: string,
): CustomConnectorErrors {
  const errors: CustomConnectorErrors = {};
  const name = form.name.trim();

  if (!name) {
    errors.name = 'Give this connector a name.';
  } else if (name.length > CONNECTOR_NAME_MAX_LENGTH) {
    errors.name = `Keep the name under ${CONNECTOR_NAME_MAX_LENGTH} characters.`;
  } else if (BUILT_IN_SERVER_KEYS.some((key) => sameName(key, name))) {
    errors.name = 'That name is used by a built-in connector. Choose another.';
  } else if (
    existingNames.some((existing) => sameName(existing, name) && !(editingName && sameName(existing, editingName)))
  ) {
    errors.name = 'You already have a connector with this name.';
  }

  const urlError = validateConnectorUrl(form.url);

  if (urlError) {
    errors.url = urlError;
  }

  const header = form.authHeader.trim();

  if (form.token.trim() && !/^[A-Za-z0-9-]{1,64}$/.test(header)) {
    errors.authHeader = 'Use a header name made of letters, numbers and dashes, such as Authorization.';
  }

  if (/[\r\n]/.test(form.token)) {
    errors.token = 'The token must be on a single line.';
  }

  return errors;
}

export function hasErrors(errors: CustomConnectorErrors) {
  return Object.values(errors).some(Boolean);
}

/** The value sent in the auth header. A bare token sent as Authorization becomes "Bearer <token>". */
export function authHeaderValue(header: string, token: string): string {
  const trimmed = token.trim();

  if (header.trim().toLowerCase() === 'authorization' && !/\s/.test(trimmed)) {
    return `Bearer ${trimmed}`;
  }

  return trimmed;
}

/**
 * Turns the form into the MCP server config. Addresses ending in /sse use the older SSE transport.
 * When editing, an empty token keeps the current one: browsers in a team workspace never get
 * tokens back (they arrive blank), and the server fills a blank value from what it stored.
 */
export function formToServerConfig(form: CustomConnectorForm, previous?: MCPServerConfig): MCPServerConfig {
  const url = form.url.trim();
  const type = new URL(url).pathname.replace(/\/+$/, '').endsWith('/sse') ? 'sse' : 'streamable-http';
  const token = form.token.trim();
  const header = form.authHeader.trim() || DEFAULT_AUTH_HEADER;

  if (token) {
    return { type, url, headers: { [header]: authHeaderValue(header, token) } };
  }

  const kept = previous && isRemoteConfig(previous) && previous.url === url ? previous.headers?.[header] : undefined;

  return kept === undefined ? { type, url } : { type, url, headers: { [header]: kept } };
}

/** True when an edited connector already has a token saved (it is not shown, only kept). */
export function hasSavedToken(config?: MCPServerConfig): boolean {
  return Boolean(config && isRemoteConfig(config) && Object.keys(config.headers ?? {}).length > 0);
}

/** Fills the form from a saved remote server, for editing. */
export function serverConfigToForm(name: string, config: MCPServerConfig): CustomConnectorForm {
  if (!isRemoteConfig(config)) {
    return { ...EMPTY_CONNECTOR_FORM, name };
  }

  const [header, value] = Object.entries(config.headers ?? {})[0] ?? [DEFAULT_AUTH_HEADER, ''];
  const token = header.toLowerCase() === 'authorization' ? value.replace(/^Bearer\s+/i, '') : value;

  return { name, url: config.url, authHeader: header, token };
}

/** Saves a connector (new or edited) as switched on. */
export function upsertConnector<T extends ConnectorServerSettings>(
  settings: T,
  form: CustomConnectorForm,
  previousName?: string,
): T {
  const name = form.name.trim();
  const mcpServers = { ...settings.mcpConfig.mcpServers };
  const disabledServers = { ...settings.disabledServers };
  const previous = previousName ? (mcpServers[previousName] ?? disabledServers[previousName]) : undefined;

  if (previousName) {
    delete mcpServers[previousName];
    delete disabledServers[previousName];
  }

  delete disabledServers[name];
  mcpServers[name] = formToServerConfig(form, previous);

  return { ...settings, mcpConfig: { ...settings.mcpConfig, mcpServers }, disabledServers };
}

/** Switches a connector on or off; its details are kept either way. */
export function setConnectorEnabled<T extends ConnectorServerSettings>(settings: T, name: string, enabled: boolean): T {
  const mcpServers = { ...settings.mcpConfig.mcpServers };
  const disabledServers = { ...settings.disabledServers };
  const config = mcpServers[name] ?? disabledServers[name];

  if (!config) {
    return settings;
  }

  delete mcpServers[name];
  delete disabledServers[name];

  if (enabled) {
    mcpServers[name] = config;
  } else {
    disabledServers[name] = config;
  }

  return { ...settings, mcpConfig: { ...settings.mcpConfig, mcpServers }, disabledServers };
}

export function removeConnector<T extends ConnectorServerSettings>(settings: T, name: string): T {
  const mcpServers = { ...settings.mcpConfig.mcpServers };
  const disabledServers = { ...settings.disabledServers };

  delete mcpServers[name];
  delete disabledServers[name];

  return { ...settings, mcpConfig: { ...settings.mcpConfig, mcpServers }, disabledServers };
}

function describeAddress(config: MCPServerConfig) {
  return isRemoteConfig(config) ? config.url : [config.command, ...(config.args ?? [])].join(' ');
}

function toolCount(server: MCPServer | undefined) {
  return server?.status === 'available' ? Object.keys(server.tools ?? {}).length : 0;
}

/** Rows for the connector list, in name order, with status from the last connection check. */
export function listCustomConnectors(
  settings: ConnectorServerSettings,
  serverTools: MCPServerTools,
  checking = false,
): CustomConnectorRow[] {
  const rows: CustomConnectorRow[] = [];

  for (const [name, config] of Object.entries(settings.mcpConfig.mcpServers)) {
    if (BUILT_IN_SERVER_KEYS.includes(name)) {
      continue;
    }

    const server = serverTools[name];

    const status: CustomConnectorStatus = checking
      ? 'checking'
      : server?.status === 'available'
        ? 'connected'
        : server
          ? 'unavailable'
          : 'checking';

    rows.push({
      name,
      address: describeAddress(config),
      enabled: true,
      editable: isRemoteConfig(config),
      status,
      toolCount: toolCount(server),
      error: server?.status === 'unavailable' ? server.error : undefined,
    });
  }

  for (const [name, config] of Object.entries(settings.disabledServers)) {
    if (BUILT_IN_SERVER_KEYS.includes(name) || name in settings.mcpConfig.mcpServers) {
      continue;
    }

    rows.push({
      name,
      address: describeAddress(config),
      enabled: false,
      editable: isRemoteConfig(config),
      status: 'off',
      toolCount: 0,
    });
  }

  return rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

export function connectorNames(settings: ConnectorServerSettings): string[] {
  return [...Object.keys(settings.mcpConfig.mcpServers), ...Object.keys(settings.disabledServers)].filter(
    (name) => !BUILT_IN_SERVER_KEYS.includes(name),
  );
}
