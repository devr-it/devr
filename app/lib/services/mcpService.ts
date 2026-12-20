import { createMCPClient as openMcpClient } from '@ai-sdk/mcp';
import { Experimental_StdioMCPTransport as StdioTransport } from '@ai-sdk/mcp/mcp-stdio';
import { StreamableHTTPClientTransport as StreamableHttpTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { convertToModelMessages, type Tool, type ToolSet, type UIMessage, type UIMessageStreamWriter } from 'ai';
import { z } from 'zod';
import * as parts from '~/lib/common/messages/conversation';
import { migrateLegacyMessages } from '~/lib/persistence/messages/messageMigration';
import type * as chatContext from '~/types/context';
import * as toolOutcome from '~/utils/constants';
import * as logging from '~/utils/logger';
import { redactSecrets } from '~/utils/redact';

/*
 * Server side of connectors (MCP servers). For each configured server this
 * opens a client, gathers the tools it offers into one registry, and runs a
 * tool call only after the person approved it in the chat.
 */

const log = logging.createScopedLogger('connectors');

/* ---------- configuration ---------- */

const stringMap = z.record(z.string(), z.string());
const endpoint = z.string().url('URL must be a valid URL format');

/** Accepts an optional `type` equal to `kind`, and always outputs it. */
const tagged = <Kind extends string, Shape extends z.ZodRawShape>(kind: Kind, shape: Shape) =>
  z.object({ type: z.enum([kind]).optional(), ...shape }).transform((config) => ({ ...config, type: kind as Kind }));

const text = z.string();

export const stdioServerConfigSchema = tagged('stdio', {
  command: text.min(1, 'Command cannot be empty'),
  args: text.array().optional(),
  cwd: text.optional(),
  env: stringMap.optional(),
});

export const sseServerConfigSchema = tagged('sse', { url: endpoint, headers: stringMap.optional() });

export const streamableHTTPServerConfigSchema = tagged('streamable-http', {
  url: endpoint,
  headers: stringMap.optional(),
});

export const mcpServerConfigSchema = stdioServerConfigSchema
  .or(sseServerConfigSchema)
  .or(streamableHTTPServerConfigSchema);

export const mcpConfigSchema = z.object({ mcpServers: z.record(z.string(), mcpServerConfigSchema) });

export type MCPServerConfig = z.output<typeof mcpServerConfigSchema>;
export type MCPConfig = z.output<typeof mcpConfigSchema>;

export type MCPClient = { serverName: string; tools: () => Promise<ToolSet>; close: () => Promise<void> };

/** A server as the settings screen sees it: reachable with its tools, or not with the reason. */
export type MCPServer =
  | { status: 'available'; tools: ToolSet; client: MCPClient; config: MCPServerConfig }
  | { status: 'unavailable'; error: string; client: MCPClient | null; config: MCPServerConfig };

/** Every configured server by name. */
export type MCPServerTools = { [serverName: string]: MCPServer };

const SCHEMA_BY_TYPE = {
  stdio: stdioServerConfigSchema,
  sse: sseServerConfigSchema,
  'streamable-http': streamableHTTPServerConfigSchema,
} as const;

type TransportKind = keyof typeof SCHEMA_BY_TYPE;

const isTransportKind = (value: unknown): value is TransportKind =>
  typeof value === 'string' && Object.hasOwn(SCHEMA_BY_TYPE, value);

/** Validates one server's settings, explaining the usual mistakes in plain words. */
function parseServerConfig(name: string, raw: Record<string, unknown>): MCPServerConfig {
  const { command, url } = raw;

  if (command !== undefined && url !== undefined) {
    throw new Error('a server has either a "command" or a "url", not both.');
  }

  const kind = raw.type ?? (command !== undefined ? 'stdio' : undefined);

  if (!kind && url !== undefined) {
    throw new Error('a server with a "url" needs a "type": "sse" or "streamable-http".');
  }

  if (!isTransportKind(kind)) {
    throw new Error('unknown "type": use "stdio", "sse" or "streamable-http".');
  }

  if (kind === 'stdio' ? command === undefined : url === undefined) {
    throw new Error(kind === 'stdio' ? 'missing "command" field.' : 'missing "url" field.');
  }

  const checked = SCHEMA_BY_TYPE[kind].safeParse({ ...raw, type: kind });

  if (checked.success) {
    return checked.data;
  }

  const problems = checked.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`);

  throw new Error(`Invalid configuration for server "${name}": ${problems.join('; ')}`);
}

/** Copy with every header and env value blanked, so connector secrets never reach a browser. */
function redactConfig(config: MCPServerConfig): MCPServerConfig {
  const blanked = (values: Record<string, string>) => Object.fromEntries(Object.keys(values).map((key) => [key, '']));
  const copy = { ...config } as MCPServerConfig & { headers?: Record<string, string>; env?: Record<string, string> };

  if (copy.headers) {
    copy.headers = blanked(copy.headers);
  }

  if (copy.env) {
    copy.env = blanked(copy.env);
  }

  return copy;
}

/* ---------- Browser Use ---------- */

/** The hosted browser connector's server id. */
const HOSTED_BROWSER = 'browser-use-cloud';

const BROWSER_USE_FUNDS_URL = 'https://cloud.browser-use.com/billing';

/** What the model sees when the hosted browser account has no funds left. */
const BROWSER_USE_OUT_OF_FUNDS = {
  isError: true,
  error: `The Browser Use account is out of funds, so no task was started. It can be topped up at ${BROWSER_USE_FUNDS_URL}.`,
};

/* ---------- service ---------- */

/** Which tool calls may run this request. */
type InvocationOptions = { browserUseCloudEnabled?: boolean; disabledTools?: string[] };

export class MCPService {
  static #instances = new Map<string, MCPService>();
  static #scopeKey: () => string = () => '';

  /**
   * Team mode: one instance per organization (docs/organizations.md), so one
   * organization's connectors, their credentials and tools never serve another.
   * The server entry registers the key (the organization of the current request).
   */
  static useScopeKey(scopeKey: () => string) {
    this.#scopeKey = scopeKey;
  }

  /** The instance of the current organization (the one process-wide instance outside team mode). */
  static getInstance() {
    const key = this.#scopeKey();

    let instance = this.#instances.get(key);

    if (!instance) {
      instance = new MCPService();
      this.#instances.set(key, instance);
    }

    return instance;
  }

  #settings: MCPConfig = { mcpServers: {} };
  #states: MCPServerTools = {};
  #registry: ToolSet = {};
  #ownerOf = new Map<string, string>();

  /* Team mode passes a fetch that only reaches public addresses, so no connector can probe the internal network. */
  #fetcher?: typeof fetch;

  /** Adds a server's tools to the registry. On a name clash the server registered last wins. */
  register(serverName: string, tools: ToolSet) {
    Object.entries(tools).forEach(([toolName, definition]) => {
      const earlier = this.#ownerOf.get(toolName);

      if (earlier !== undefined && earlier !== serverName) {
        log.warn(`Tool "${toolName}" from "${serverName}" replaces the one from "${earlier}"`);
      }

      this.#registry[toolName] = definition;
      this.#ownerOf.set(toolName, serverName);
    });
  }

  get tools(): ToolSet {
    return this.#registry;
  }

  /** The tools as offered to the model: described, but never executed until approved. */
  get toolsWithoutExecute(): ToolSet {
    const described: ToolSet = {};

    for (const [toolName, definition] of Object.entries(this.#registry)) {
      described[toolName] = { ...definition, execute: undefined };
    }

    return described;
  }

  isValidToolName(name: string): boolean {
    return Object.hasOwn(this.#registry, name);
  }

  getToolServerName(name: string): string | undefined {
    return this.#ownerOf.get(name);
  }

  /** toolsWithoutExecute minus the tools and servers the person switched off. */
  getToolsWithoutExecute(filters: { disabledServers?: string[]; disabledTools?: string[] } = {}): ToolSet {
    const offTools = new Set(filters.disabledTools ?? []);
    const offServers = new Set(filters.disabledServers ?? []);
    const offered: ToolSet = {};

    for (const [toolName, definition] of Object.entries(this.toolsWithoutExecute)) {
      const owner = this.#ownerOf.get(toolName);

      if (!offTools.has(toolName) && !(owner && offServers.has(owner))) {
        offered[toolName] = definition;
      }
    }

    return offered;
  }

  /** Server states safe to send to a browser: client handles dropped, secrets blanked. */
  getServerTools(): MCPServerTools {
    const safe: MCPServerTools = {};

    for (const [name, state] of Object.entries(this.#states)) {
      safe[name] = { ...state, client: null, config: redactConfig(state.config) } as MCPServer;
    }

    return safe;
  }

  /** Replaces the whole configuration: closes every client, then connects to each server afresh. */
  async updateConfig(config: MCPConfig, options: { fetch?: typeof fetch } = {}): Promise<MCPServerTools> {
    this.#settings = config;
    this.#fetcher = options.fetch;

    await this.#disconnectAll();

    const servers = Object.entries(config.mcpServers ?? {});
    await Promise.allSettled(servers.map(([name, server]) => this.#refresh(name, server, null)));

    return this.getServerTools();
  }

  /** Lists every server's tools again, reconnecting the ones that have no client. */
  async checkServersAvailabilities(): Promise<MCPServerTools> {
    this.#registry = {};
    this.#ownerOf.clear();

    const checks = Object.entries(this.#states).map(([name, state]) => {
      const config = this.#settings.mcpServers[name] ?? state.config;
      return this.#refresh(name, config, state.client, 'could not connect to server');
    });

    await Promise.allSettled(checks);

    return this.getServerTools();
  }

  async #dial(name: string, stored: MCPServerConfig): Promise<MCPClient> {
    const config = parseServerConfig(name, stored as unknown as Record<string, unknown>);
    const fetchOverride = this.#fetcher === undefined ? {} : { fetch: this.#fetcher };

    let transport;

    switch (config.type) {
      case 'stdio':
        transport = new StdioTransport(config);
        break;
      case 'sse':
        transport = { ...config, ...fetchOverride };
        break;
      default:
        transport = new StreamableHttpTransport(new URL(config.url), {
          requestInit: { headers: config.headers },
          ...fetchOverride,
        });
    }

    const opened = await openMcpClient({ transport });

    return Object.assign(opened, { serverName: name });
  }

  /** Connects (unless a client is given) and records the server as available with its tools, or unavailable. */
  async #refresh(name: string, config: MCPServerConfig, client: MCPClient | null, failedToConnect?: string) {
    let connected = client;

    if (connected === null) {
      try {
        connected = await this.#dial(name, config);
      } catch (failure) {
        log.error(`Could not connect to connector "${name}"`, failure);

        const detail = failedToConnect ?? redactSecrets(failure instanceof Error ? failure.message : '');
        this.#states[name] = { status: 'unavailable', error: detail, client: null, config };

        return;
      }
    }

    try {
      const offered = await connected.tools();
      this.register(name, offered);
      this.#states[name] = { status: 'available', tools: offered, client: connected, config };
    } catch (failure) {
      log.error(`Connector "${name}" did not list its tools`, failure);

      const reason = 'the server did not list its tools';
      this.#states[name] = { status: 'unavailable', error: reason, client: connected, config };
    }
  }

  async #disconnectAll() {
    const clients = Object.values(this.#states).map((state) => state.client?.close());
    await Promise.allSettled(clients);

    this.#states = {};
    this.#registry = {};
    this.#ownerOf.clear();
  }

  /** Lets the chat show which connector a tool call goes to. */
  processToolCall(call: { toolCallId?: string; toolName?: string; input?: unknown }, stream: UIMessageStreamWriter) {
    const { toolCallId, toolName } = call;

    if (!toolCallId || !toolName || !this.isValidToolName(toolName)) {
      return;
    }

    const serverName = this.#ownerOf.get(toolName);

    if (!serverName) {
      return;
    }

    const { description } = this.#registry[toolName] as { description?: unknown };

    const data: chatContext.ToolCallAnnotation = {
      toolCallId,
      serverName,
      toolName,
      toolDescription: typeof description === 'string' ? description : 'No description available',
    } as chatContext.ToolCallAnnotation;

    stream.write({ type: 'data-toolCall', data });
  }

  async #execute(toolName: string, toolCallId: string, input: unknown, messages: UIMessage[]) {
    const definition: Tool | undefined = this.#registry[toolName];

    if (typeof definition?.execute !== 'function') {
      return toolOutcome.TOOL_NO_EXECUTE_FUNCTION;
    }

    try {
      // convertToModelMessages only reads `parts`, so older saved messages are upgraded first.
      const modelMessages = await convertToModelMessages(migrateLegacyMessages(messages) as UIMessage[]);
      return await definition.execute(input as never, { messages: modelMessages, toolCallId } as never);
    } catch (failure) {
      log.error(`Tool "${toolName}" failed`, failure);

      const outOfFunds = failure instanceof Error && /insufficient balance/i.test(failure.message);
      const browserUse = this.#ownerOf.get(toolName) === HOSTED_BROWSER;

      return browserUse && outOfFunds ? BROWSER_USE_OUT_OF_FUNDS : toolOutcome.TOOL_EXECUTION_ERROR;
    }
  }

  /** What to do with one tool part of the last message: leave it, deny it, or run it. */
  #decide(part: unknown, options: { browserUseCloudEnabled?: boolean; disabledTools?: string[] }) {
    const toolName = parts.isToolPart(part) ? parts.getToolName(part) : undefined;

    if (!toolName || !this.isValidToolName(toolName) || parts.getToolState(part) !== 'output-available') {
      return undefined;
    }

    const reply = parts.getToolOutput(part);

    const blocked =
      options.disabledTools?.includes(toolName) ||
      (this.#ownerOf.get(toolName) === HOSTED_BROWSER && !options.browserUseCloudEnabled);

    if (blocked || reply === toolOutcome.TOOL_EXECUTION_APPROVAL.REJECT) {
      return { toolName, verdict: 'deny' as const };
    }

    return reply === toolOutcome.TOOL_EXECUTION_APPROVAL.APPROVE ? { toolName, verdict: 'run' as const } : undefined;
  }

  /**
   * Handles the approval answers in the last message: approved calls run,
   * rejected or switched-off ones are recorded as denied. Each result is also
   * streamed to the chat.
   */
  async processToolInvocations(
    history: Array<UIMessage>,
    stream: UIMessageStreamWriter,
    options: InvocationOptions = {},
  ): Promise<Array<UIMessage>> {
    const latest = history.at(-1);

    if (!latest?.parts) {
      return history;
    }

    const updated = await Promise.all(
      latest.parts.map(async (part) => {
        const decision = this.#decide(part, options);

        if (!decision) {
          return part;
        }

        const toolCallId = parts.getToolCallId(part) as string;

        const output =
          decision.verdict === 'deny'
            ? toolOutcome.TOOL_EXECUTION_DENIED
            : await this.#execute(decision.toolName, toolCallId, parts.getToolInput(part), history);

        stream.write({ type: 'tool-output-available', toolCallId, output });

        return { ...part, output, state: 'output-available' };
      }),
    );

    return [...history.slice(0, -1), { ...latest, parts: updated }] as UIMessage[];
  }
}
