import { create } from 'zustand';
import type { MCPConfig, MCPServerConfig, MCPServerTools } from '~/lib/services/mcpService';

/*
 * Connector settings: the custom MCP servers, the built-in connectors, which
 * tools the AI may use, and web search. A single-person install keeps them in
 * this browser; a team workspace keeps the server list on the server (only
 * admins change it) while each member's on/off choices stay in the browser.
 */

const SAVED_SETTINGS_KEY = 'mcp_settings';
const CONFIG_ENDPOINT = '/api/mcp-update-config';
const CHECK_ENDPOINT = '/api/mcp-check';

export type ConnectorId = 'browserUseCloud';

/** A fresh install's settings; their shape is the settings type. */
const DEFAULTS = {
  mcpConfig: { mcpServers: {} } as MCPConfig,

  /** Custom connectors that are switched off: kept here so they are not connected or offered to the AI. */
  disabledServers: {} as Record<string, MCPServerConfig>,
  maxLLMSteps: 5,
  webSearchEnabled: true,
  connectorEnabled: { browserUseCloud: false } as Record<ConnectorId, boolean>,
  toolEnabled: {} as Record<string, boolean>,
};

export type MCPSettings = typeof DEFAULTS;

/** The store's data before anything is loaded. */
const STARTING_STATE = {
  isInitialized: false,
  settings: DEFAULTS,
  serverTools: {} as MCPServerTools,
  error: null as string | null,
  isUpdatingConfig: false,

  /** Team workspaces keep one shared connector list on the server; only admins change it. */
  managed: false,
  canEdit: true,
};

type Actions = {
  initialize(): Promise<void>;
  updateSettings(next: MCPSettings): Promise<void>;
  setWebSearchEnabled(on: boolean): void;
  setConnectorEnabled(connector: ConnectorId, on: boolean): void;
  setToolEnabled(tool: string, on: boolean): void;
  checkServersAvailabilities(): Promise<void>;
};

type SharedConnectors = Partial<Pick<MCPSettings, 'mcpConfig' | 'disabledServers'>> & {
  managed: boolean;
  canEdit?: boolean;
  serverTools?: MCPServerTools;
};

const hasWindow = () => typeof window === 'object';
const describe = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));
const httpFailure = (reply: Response) => `Server responded with ${reply.status}: ${reply.statusText}`;

/** Saved settings laid over the defaults, nested maps included. */
function withDefaults(saved: Partial<MCPSettings>): MCPSettings {
  const merged = Object.assign({}, DEFAULTS, saved);

  merged.connectorEnabled = Object.assign({}, DEFAULTS.connectorEnabled, saved.connectorEnabled);
  merged.toolEnabled = Object.assign({}, DEFAULTS.toolEnabled, saved.toolEnabled);
  merged.disabledServers = Object.assign({}, saved.disabledServers);

  return merged;
}

function remember(settings: MCPSettings) {
  if (hasWindow()) {
    localStorage.setItem(SAVED_SETTINGS_KEY, JSON.stringify(settings));
  }
}

/** What this browser saved: undefined when nothing was, and an error when it cannot be read. */
function recall(): Partial<MCPSettings> | undefined {
  const text = localStorage.getItem(SAVED_SETTINGS_KEY);
  return text === null ? undefined : (JSON.parse(text) as Partial<MCPSettings>);
}

/** The workspace's shared connectors in team mode, or null for a single-person install. */
async function sharedConnectors() {
  const reply = await fetch(CONFIG_ENDPOINT).catch(() => null);
  const shared = reply?.ok ? ((await reply.json().catch(() => null)) as SharedConnectors | null) : null;

  if (!shared?.managed) {
    return null;
  }

  return {
    canEdit: shared.canEdit === true,
    mcpConfig: shared.mcpConfig ?? { mcpServers: {} },
    disabledServers: shared.disabledServers ?? {},
    serverTools: shared.serverTools ?? {},
  };
}

/** Sends the server list to the server, which connects to it and returns each server's tools. */
async function sendServerList(payload: MCPConfig & Partial<Pick<MCPSettings, 'disabledServers'>>) {
  const reply = await fetch(CONFIG_ENDPOINT, {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  });

  if (reply.ok) {
    return (await reply.json()) as MCPServerTools;
  }

  const failure = (await reply.json().catch(() => null)) as { error?: string } | null;
  throw new Error(failure?.error || httpFailure(reply));
}

export const useMCPStore = create<typeof STARTING_STATE & Actions>((set, get) => {
  /** Applies a change to the member's own choices and remembers it. */
  const adjust = (edit: (current: MCPSettings) => MCPSettings) => {
    const settings = edit(get().settings);
    remember(settings);
    set({ settings });
  };

  /** Team mode: the shared list from the server, the member's own switches from this browser. */
  const adoptShared = (shared: NonNullable<Awaited<ReturnType<typeof sharedConnectors>>>) => {
    let own: Partial<MCPSettings> = {};

    try {
      own = recall() ?? {};
    } catch {
      // Unreadable personal choices fall back to the defaults.
    }

    const { mcpConfig, disabledServers, serverTools, canEdit } = shared;
    set({ settings: { ...withDefaults(own), mcpConfig, disabledServers }, serverTools, canEdit, managed: true });
  };

  /** Single-person mode: whatever this browser saved, connected again. */
  const adoptLocal = async () => {
    let own: Partial<MCPSettings> | undefined;

    try {
      own = recall();
    } catch (problem) {
      set({ error: `Error parsing saved mcp config: ${describe(problem)}` });
      return;
    }

    if (own === undefined) {
      remember(DEFAULTS);
      return;
    }

    const settings = withDefaults(own);
    set({ settings });

    await sendServerList(settings.mcpConfig).then(
      (serverTools) => set({ serverTools }),
      (problem) => set({ error: `Error connecting saved connectors: ${describe(problem)}` }),
    );
  };

  let opening: Promise<void> | undefined;

  async function loadConnectors() {
    if (hasWindow()) {
      const shared = await sharedConnectors();

      if (shared) {
        adoptShared(shared);
      } else {
        await adoptLocal();
      }
    }

    set({ isInitialized: true });
  }

  return {
    ...STARTING_STATE,

    initialize() {
      if (get().isInitialized) {
        return Promise.resolve();
      }

      opening ??= loadConnectors().finally(() => {
        opening = undefined;
      });

      return opening;
    },

    async updateSettings(next) {
      if (get().isUpdatingConfig) {
        return;
      }

      set({ isUpdatingConfig: true });

      // A team server also needs the switched-off list, since it keeps the shared copy.
      const payload = get().managed ? { ...next.mcpConfig, disabledServers: next.disabledServers } : next.mcpConfig;

      try {
        const serverTools = await sendServerList(payload);
        remember(next);
        set({ settings: next, serverTools });
      } finally {
        set({ isUpdatingConfig: false });
      }
    },

    setWebSearchEnabled: (on) => adjust((current) => ({ ...current, webSearchEnabled: on })),

    setConnectorEnabled: (connector, on) =>
      adjust((current) => ({ ...current, connectorEnabled: { ...current.connectorEnabled, [connector]: on } })),

    setToolEnabled: (tool, on) =>
      adjust((current) => ({ ...current, toolEnabled: { ...current.toolEnabled, [tool]: on } })),

    async checkServersAvailabilities() {
      const reply = await fetch(CHECK_ENDPOINT, { method: 'GET' });

      if (!reply.ok) {
        throw new Error(httpFailure(reply));
      }

      set({ serverTools: (await reply.json()) as MCPServerTools });
    },
  };
});
