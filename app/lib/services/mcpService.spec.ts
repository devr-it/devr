/*
 * MCPService behaviour: config schemas, the tool registry, the chat-facing
 * tool-call announcements, approved/denied tool runs and server connection
 * management. The MCP client and the two transport constructors are replaced
 * by recorders; everything else (zod, message helpers, convertToModelMessages)
 * is real.
 */
import type * as AI from 'ai';
import * as fc from 'fast-check';
import { vi, it, expect, describe, beforeEach } from 'vitest';
import * as svc from './mcpService';
import * as msgParts from '~/lib/persistence/messageMigration';
import * as outcome from '~/utils/constants';

const rec = vi.hoisted(() => ({
  createClient: vi.fn(),
  stdioArgs: vi.fn(),
  httpArgs: vi.fn(),
}));

vi.mock('@ai-sdk/mcp', () => ({ createMCPClient: rec.createClient }));

vi.mock('@ai-sdk/mcp/mcp-stdio', () => {
  function stdioDouble(options: unknown) {
    rec.stdioArgs(options);
  }

  return { Experimental_StdioMCPTransport: stdioDouble };
});

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => {
  function httpDouble(where: URL, opts: unknown) {
    rec.httpArgs(where, opts);
  }

  return { StreamableHTTPClientTransport: httpDouble };
});

const APPROVE = outcome.TOOL_EXECUTION_APPROVAL.APPROVE;
const REJECT = outcome.TOOL_EXECUTION_APPROVAL.REJECT;

type Sink = AI.UIMessageStreamWriter & { write: ReturnType<typeof vi.fn> };

function sink(): Sink {
  return { write: vi.fn(), merge: vi.fn(), onError: undefined } as unknown as Sink;
}

/** Fake client: `tools()` resolves to the listing, or rejects if given an Error. */
function fakeClient(listing: Record<string, unknown> | Error) {
  const tools = vi.fn(async () => {
    if (listing instanceof Error) {
      throw listing;
    }

    return listing as AI.ToolSet;
  });

  return { tools, close: vi.fn(async () => undefined) };
}

function withTools(server: string, tools: Record<string, unknown>) {
  const service = new svc.MCPService();
  service.register(server, tools as AI.ToolSet);

  return service;
}

/** A current-format tool part answered by the approval dialog. */
function answeredPart(tool: string, reply: unknown, input: Record<string, unknown> = {}) {
  return { type: `tool-${tool}`, toolCallId: `id-${tool}`, state: 'output-available', input, output: reply };
}

function streamed(toolCallId: string, output: unknown) {
  return { type: 'tool-output-available', toolCallId, output };
}

function lastAssistant(...partList: unknown[]) {
  return [{ id: 'reply', role: 'assistant', parts: partList }] as unknown as AI.UIMessage[];
}

function outputAt(list: AI.UIMessage[], index = 0) {
  const final = list[list.length - 1];
  return msgParts.getToolOutput(final.parts[index]);
}

async function connect(config: Record<string, unknown>, opts?: { fetch?: typeof fetch }) {
  const service = new svc.MCPService();
  const states = await service.updateConfig({ mcpServers: config } as unknown as svc.MCPConfig, opts);

  return { service, states };
}

beforeEach(() => {
  Object.values(rec).forEach((fn) => fn.mockReset());
});

describe('config schemas', () => {
  it('a command-only server is typed stdio and keeps args, cwd and env', () => {
    const parsed = svc.stdioServerConfigSchema.parse({
      command: 'node',
      args: ['notes-server.js'],
      cwd: '/opt/notes',
      env: { LANG: 'C' },
    });

    expect(parsed).toStrictEqual({
      type: 'stdio',
      command: 'node',
      args: ['notes-server.js'],
      cwd: '/opt/notes',
      env: { LANG: 'C' },
    });
  });

  it.each([
    ['nothing at all', {}],
    ['an empty command', { command: '' }],
  ])('stdio refuses %s', (_label, input) => {
    expect(svc.stdioServerConfigSchema.safeParse(input).success).toBe(false);
  });

  it('sse and streamable-http get their type filled in, headers kept', () => {
    expect(svc.sseServerConfigSchema.parse({ url: 'https://weather.example/stream' })).toStrictEqual({
      url: 'https://weather.example/stream',
      type: 'sse',
    });

    const http = svc.streamableHTTPServerConfigSchema.parse({
      url: 'https://weather.example/mcp',
      headers: { 'X-Region': 'eu' },
    });
    expect(http.type).toBe('streamable-http');
    expect(http).toStrictEqual({ ...http, url: 'https://weather.example/mcp', headers: { 'X-Region': 'eu' } });
    expect(Object.keys(http).sort()).toStrictEqual(['headers', 'type', 'url']);
  });

  it('gives a readable message for a malformed URL', () => {
    const result = svc.streamableHTTPServerConfigSchema.safeParse({ url: 'weather dot example' });

    expect(result.success).toBeFalsy();
    expect(result.error?.issues.map((i) => i.message)).toStrictEqual(['URL must be a valid URL format']);
  });

  it.each([
    ['stdio', { type: 'stdio', command: 'python3' }],
    ['sse', { type: 'sse', url: 'https://weather.example' }],
    ['streamable-http', { type: 'streamable-http', url: 'https://weather.example' }],
  ])('the union accepts a %s server', (kind, input) => {
    expect(svc.mcpServerConfigSchema.parse(input).type).toBe(kind);
  });

  it('the union refuses an unknown transport', () => {
    expect(svc.mcpServerConfigSchema.safeParse({ type: 'websocket', url: 'wss://weather.example' }).success).toBe(
      false,
    );
  });

  it('a settings file is a map of named servers under mcpServers', () => {
    const parsed = svc.mcpConfigSchema.parse({
      mcpServers: {
        notes: { command: 'python3' },
        weather: { type: 'streamable-http', url: 'https://weather.example' },
      },
    });

    expect(Object.entries(parsed.mcpServers).map(([k, v]) => `${k}:${v.type}`)).toStrictEqual([
      'notes:stdio',
      'weather:streamable-http',
    ]);
    expect(svc.mcpConfigSchema.safeParse({ connectors: {} }).success).toBe(false);
  });
});

describe('tool registry', () => {
  it('getInstance always returns the same service', () => {
    const shared = svc.MCPService.getInstance();

    expect(shared).toBeInstanceOf(svc.MCPService);
    expect(svc.MCPService.getInstance()).toBe(shared);
  });

  it('records the owning server; a later registration takes over a clashing name', () => {
    const notesLookup = { description: 'notes lookup' };
    const wikiLookup = { description: 'wiki lookup' };
    const service = withTools('notes', { lookup: notesLookup, append_note: {} });

    service.register('wiki', { lookup: wikiLookup } as unknown as AI.ToolSet);

    expect(service.tools.lookup).toBe(wikiLookup);
    expect(service.getToolServerName('lookup')).toBe('wiki');
    expect(service.getToolServerName('append_note')).toBe('notes');
    expect(service.getToolServerName('missing')).toBeUndefined();
    expect(service.isValidToolName('append_note')).toBe(true);
    expect(service.isValidToolName('missing')).toBe(false);
  });

  it('the model-facing copy has no execute, while the registry keeps it', () => {
    const run = vi.fn<(...args: unknown[]) => unknown>();
    const service = withTools('notes', { append_note: { description: 'Appends', execute: run } });

    expect(service.toolsWithoutExecute.append_note).toStrictEqual({ description: 'Appends', execute: undefined });
    expect(service.tools.append_note.execute).toBe(run);
  });

  it('filters by disabled tool names and disabled servers', () => {
    const service = withTools('notes', { n_read: {}, n_write: {} });
    service.register('wiki', { w_search: {} } as unknown as AI.ToolSet);

    const offered = (filters?: { disabledServers?: string[]; disabledTools?: string[] }) =>
      Object.keys(service.getToolsWithoutExecute(filters));

    expect(offered()).toStrictEqual(['n_read', 'n_write', 'w_search']);
    expect(offered({ disabledTools: ['n_write'] })).toStrictEqual(['n_read', 'w_search']);
    expect(offered({ disabledServers: ['notes'] })).toStrictEqual(['w_search']);
    expect(offered({ disabledServers: ['wiki'], disabledTools: ['n_read'] })).toStrictEqual(['n_write']);
    expect(offered({ disabledServers: ['notes', 'wiki'] })).toStrictEqual([]);
  });

  it('every registered name is valid and owned by its server (property)', () => {
    const toolName = fc.stringMatching(/^[a-z][a-z_]{0,10}$/);

    fc.assert(
      fc.property(fc.uniqueArray(toolName, { minLength: 1, maxLength: 6 }), (names) => {
        const service = withTools('generated', Object.fromEntries(names.map((n) => [n, {}])));

        for (const n of names) {
          expect(service.isValidToolName(n)).toBe(true);
          expect(service.getToolServerName(n)).toBe('generated');
        }

        expect(Object.keys(service.toolsWithoutExecute).sort()).toStrictEqual([...names].sort());
      }),
      { numRuns: 30 },
    );
  });
});

describe('processToolCall', () => {
  it('writes a data-toolCall with server, name and description', () => {
    const service = withTools('wiki', { w_search: { description: 'Searches the wiki' } });
    const out = sink();

    service.processToolCall({ toolCallId: 'c-1', toolName: 'w_search', input: { q: 'x' } }, out);

    expect(out.write).toHaveBeenCalledTimes(1);

    const [{ type: kind, data }] = out.write.mock.calls[0];
    expect(kind).toBe('data-toolCall');
    expect(data).toStrictEqual({
      toolCallId: 'c-1',
      serverName: 'wiki',
      toolName: 'w_search',
      toolDescription: 'Searches the wiki',
    });
  });

  it.each([
    ['no description', {}],
    ['a non-string description', { description: 42 }],
  ])('uses the stock description when the tool has %s', (_label, definition) => {
    const service = withTools('wiki', { w_search: definition });
    const out = sink();

    service.processToolCall({ toolCallId: 'c-2', toolName: 'w_search' }, out);

    expect(out.write.mock.calls[0][0].data.toolDescription).toBe('No description available');
  });

  it.each([
    ['an unknown tool', { toolCallId: 'c', toolName: 'not_registered' }],
    ['a missing call id', { toolName: 'w_search' }],
    ['a missing tool name', { toolCallId: 'c' }],
    ['an empty call id', { toolCallId: '', toolName: 'w_search' }],
  ])('writes nothing for %s', (_label, call) => {
    const service = withTools('wiki', { w_search: {} });
    const out = sink();

    service.processToolCall(call, out);

    expect(out.write).not.toHaveBeenCalled();
  });
});

describe('processToolInvocations', () => {
  it('returns the very same list when the last message has no parts, and [] for []', async () => {
    const service = new svc.MCPService();
    const legacyOnly = [{ id: 'q', role: 'user', content: 'hello' }] as unknown as AI.UIMessage[];

    expect(await service.processToolInvocations(legacyOnly, sink())).toBe(legacyOnly);
    expect(await service.processToolInvocations([], sink())).toStrictEqual([]);
  });

  it('ignores text, unregistered tools, pending calls and unrecognised answers', async () => {
    const run = vi.fn<(...args: unknown[]) => unknown>();
    const service = withTools('wiki', { w_search: { execute: run } });
    const out = sink();

    const partList = [
      { type: 'text', text: 'Looking it up' },
      answeredPart('foreign_tool', APPROVE),
      { type: 'tool-w_search', toolCallId: 'pending', state: 'input-available', input: {} },
      answeredPart('w_search', 'not sure'),
    ];

    const result = await service.processToolInvocations(lastAssistant(...partList), out);

    expect(result[0].parts).toStrictEqual(partList);
    expect(run).not.toHaveBeenCalled();
    expect(out.write).not.toHaveBeenCalled();
  });

  it('runs an approved call with input, call id and model messages, then streams the output', async () => {
    const run = vi.fn(async () => ({ hits: 3 }));
    const service = withTools('wiki', { w_search: { execute: run } });
    const out = sink();

    const history = [
      { id: 'q', role: 'user', parts: [{ type: 'text', text: 'find onboarding docs' }] },
      ...lastAssistant(answeredPart('w_search', APPROVE, { q: 'onboarding' })),
    ] as AI.UIMessage[];

    const result = await service.processToolInvocations(history, out);

    expect(run).toHaveBeenCalledTimes(1);

    const [input, ctx] = run.mock.calls[0] as unknown as [
      unknown,
      { toolCallId: string; messages: Array<{ role: string }> },
    ];
    expect(input).toStrictEqual({ q: 'onboarding' });
    expect(ctx.toolCallId).toBe('id-w_search');
    expect(ctx.messages[0].role).toBe('user');
    expect(result[1].parts[0]).toMatchObject({ state: 'output-available', output: { hits: 3 } });
    expect(out.write.mock.calls).toStrictEqual([
      [{ type: 'tool-output-available', toolCallId: 'id-w_search', output: { hits: 3 } }],
    ]);
  });

  it('a dynamic-tool part stays dynamic', async () => {
    const service = withTools('wiki', { w_search: { execute: async () => 'found it' } });

    const kind = 'dynamic-tool';
    const part = { ...answeredPart('w_search', APPROVE), type: kind, toolName: 'w_search', toolCallId: 'dyn-1' };

    const result = await service.processToolInvocations(lastAssistant(part), sink());

    expect(result[0].parts[0]).toMatchObject({ type: 'dynamic-tool', toolName: 'w_search', output: 'found it' });
  });

  it('understands approvals saved in the older tool-invocation shape', async () => {
    const run = vi.fn(async (_input: unknown) => 'legacy ran');
    const service = withTools('wiki', { w_search: { execute: run } });
    const out = sink();

    const invocation = {
      state: 'result',
      toolName: 'w_search',
      toolCallId: 'legacy-1',
      args: { q: 'old' },
      result: APPROVE,
    };

    const legacy = { toolInvocation: invocation, type: 'tool-invocation' };

    const result = await service.processToolInvocations(lastAssistant(legacy), out);

    expect(run.mock.calls[0][0]).toStrictEqual({ q: 'old' });
    expect(outputAt(result)).toBe('legacy ran');
    expect(out.write.mock.calls[0][0].toolCallId).toBe('legacy-1');
  });

  it('a rejected call is answered with the denial and not run', async () => {
    const run = vi.fn<(...args: unknown[]) => unknown>();
    const service = withTools('wiki', { w_search: { execute: run } });
    const out = sink();

    const result = await service.processToolInvocations(lastAssistant(answeredPart('w_search', REJECT)), out);

    expect(run).not.toHaveBeenCalled();
    expect(outputAt(result)).toBe(outcome.TOOL_EXECUTION_DENIED);
    expect(out.write.mock.calls[0][0]).toStrictEqual(streamed('id-w_search', outcome.TOOL_EXECUTION_DENIED));
  });

  it('an approved call to a disabled tool is denied', async () => {
    const run = vi.fn<(...args: unknown[]) => unknown>();
    const service = withTools('wiki', { w_search: { execute: run } });

    const result = await service.processToolInvocations(lastAssistant(answeredPart('w_search', APPROVE)), sink(), {
      disabledTools: ['w_search'],
    });

    expect(run).not.toHaveBeenCalled();
    expect(outputAt(result)).toBe(outcome.TOOL_EXECUTION_DENIED);
  });

  it('Browser Use tools are denied unless Browser Use is switched on', async () => {
    const run = vi.fn(async () => 'navigated');
    const service = withTools('browser-use-cloud', { navigate: { execute: run } });
    const approved = lastAssistant(answeredPart('navigate', APPROVE));

    const off = await service.processToolInvocations(approved, sink());
    expect(outputAt(off)).toBe(outcome.TOOL_EXECUTION_DENIED);
    expect(run).not.toHaveBeenCalled();

    const on = await service.processToolInvocations(approved, sink(), { browserUseCloudEnabled: true });
    expect(outputAt(on)).toBe('navigated');
  });

  it('a throwing tool yields the stock error without leaking the message', async () => {
    const service = withTools('wiki', {
      w_search: {
        execute: async () => {
          throw new Error('upstream rejected apikey=sk_live_SECRET');
        },
      },
    });

    const out = sink();

    const result = await service.processToolInvocations(lastAssistant(answeredPart('w_search', APPROVE)), out);

    expect(outputAt(result)).toBe(outcome.TOOL_EXECUTION_ERROR);
    expect(JSON.stringify(result)).not.toContain('sk_live_SECRET');
    expect(out.write).toHaveBeenCalledTimes(1);
  });

  it('an empty Browser Use balance gets a plain explanation, minus account details', async () => {
    const service = withTools('browser-use-cloud', {
      navigate: {
        execute: async () => {
          throw new Error('INSUFFICIENT BALANCE for org_hidden_77');
        },
      },
    });

    const enabled = { browserUseCloudEnabled: true };

    const convo = lastAssistant(answeredPart('navigate', APPROVE));
    const result = await service.processToolInvocations(convo, sink(), enabled);

    const reported = outputAt(result) as { isError: boolean; error: string };

    expect(reported.isError).toBe(true);
    expect(reported.error.startsWith('Browser Use has insufficient balance')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('org_hidden_77');
  });

  it('other servers get the stock error even for a balance failure', async () => {
    const service = withTools('payments', {
      charge: {
        execute: async () => {
          throw new Error('Insufficient balance');
        },
      },
    });

    const result = await service.processToolInvocations(lastAssistant(answeredPart('charge', APPROVE)), sink());

    expect(outputAt(result)).toBe(outcome.TOOL_EXECUTION_ERROR);
  });

  it('an approved tool without execute reports that', async () => {
    const service = withTools('wiki', { w_search: { description: 'describe only' } });

    const result = await service.processToolInvocations(lastAssistant(answeredPart('w_search', APPROVE)), sink());

    expect(outputAt(result)).toBe(outcome.TOOL_NO_EXECUTE_FUNCTION);
  });

  it('handles several answers at once and leaves earlier messages untouched', async () => {
    const service = withTools('wiki', { w_search: { execute: async () => 'searched' }, w_delete: {} });
    const earlier = { id: 'q', role: 'user', parts: [{ type: 'text', text: 'clean up' }] } as AI.UIMessage;

    const latest = {
      id: 'r',
      role: 'assistant',
      metadata: { stage: 'review' },
      parts: [
        { type: 'text', text: 'Doing two things' },
        answeredPart('w_search', APPROVE),
        answeredPart('w_delete', REJECT),
      ],
    } as unknown as AI.UIMessage;

    const out = sink();

    const result = await service.processToolInvocations([earlier, latest], out);

    expect(result.length).toBe(2);
    expect(result[0]).toBe(earlier);
    expect(result[1]).toMatchObject({ id: 'r', metadata: { stage: 'review' } });
    expect(result[1].parts[0]).toStrictEqual({ type: 'text', text: 'Doing two things' });
    expect([outputAt(result, 1), outputAt(result, 2)]).toStrictEqual(['searched', outcome.TOOL_EXECUTION_DENIED]);
    expect(out.write).toHaveBeenCalledTimes(2);
  });
});

describe('connecting servers', () => {
  it('starts a stdio server, registers its tools and blanks env values and client in the result', async () => {
    rec.createClient.mockResolvedValue(fakeClient({ read_note: { description: 'Reads a note' } }));

    const { service, states } = await connect({
      notes: { type: 'stdio', command: 'notes-mcp', env: { NOTES_KEY: 'hunter2', HOME: '/root' } },
    });

    expect(rec.stdioArgs.mock.calls[0][0]).toMatchObject({ command: 'notes-mcp' });
    expect(service.getToolServerName('read_note')).toBe('notes');
    expect(states.notes.status).toBe('available');
    expect(states.notes.client).toBeNull();
    expect(states.notes.config).toMatchObject({ env: { NOTES_KEY: '', HOME: '' } });
    expect(JSON.stringify(states)).not.toContain('hunter2');
  });

  it('wires sse and streamable-http transports through the supplied fetch and blanks headers', async () => {
    rec.createClient.mockResolvedValue(fakeClient({}));

    const safeFetch = vi.fn() as unknown as typeof fetch;

    const { states } = await connect(
      {
        events: { type: 'sse', url: 'https://weather.example/sse', headers: { Authorization: 'Bearer abc' } },
        calls: { type: 'streamable-http', url: 'https://weather.example/mcp', headers: { 'X-Token': 'def' } },
      },
      { fetch: safeFetch },
    );

    const sseCall = rec.createClient.mock.calls.find(
      ([arg]) => (arg as { transport: { type?: string } }).transport.type === 'sse',
    );
    expect(sseCall?.[0]).toStrictEqual({
      transport: expect.objectContaining({ type: 'sse', url: 'https://weather.example/sse', fetch: safeFetch }),
    });

    const [where, init] = rec.httpArgs.mock.calls[0] as [URL, unknown];
    expect(where).toBeInstanceOf(URL);
    expect(where.toString()).toBe('https://weather.example/mcp');
    expect(init).toStrictEqual({ requestInit: { headers: { 'X-Token': 'def' } }, fetch: safeFetch });
    expect(states.events.config).toMatchObject({ headers: { Authorization: '' } });
    expect(states.calls.config).toMatchObject({ headers: { 'X-Token': '' } });
  });

  it('omits fetch from the http transport when none is supplied', async () => {
    rec.createClient.mockResolvedValue(fakeClient({}));

    await connect({ calls: { type: 'streamable-http', url: 'https://weather.example/mcp' } });

    expect(rec.httpArgs.mock.calls[0][1]).toStrictEqual({ requestInit: { headers: undefined } });
  });

  it.each([
    [
      'command and url together',
      { command: 'node', url: 'https://weather.example' },
      'cannot have "command" and "url" defined',
    ],
    ['url without type', { url: 'https://weather.example' }, 'missing "type" field'],
    ['an unknown type', { type: 'grpc', url: 'https://weather.example' }, 'provided "type" is invalid'],
    ['stdio without command', { type: 'stdio' }, 'missing "command" field.'],
    ['http without url', { type: 'streamable-http' }, 'missing "url" field.'],
    ['sse with a bad url', { type: 'sse', url: 'not a url' }, 'url: URL must be a valid URL format'],
    ['stdio with empty command', { type: 'stdio', command: '' }, 'command: Command cannot be empty'],
  ])('reports %s as unavailable without connecting', async (_label, config, reason) => {
    const { states } = await connect({ broken: config });

    expect(states.broken).toMatchObject({ status: 'unavailable', client: null });
    expect((states.broken as { error: string }).error).toContain(reason);
    expect(rec.createClient).not.toHaveBeenCalled();
  });

  it('redacts secrets from a connection failure message', async () => {
    rec.createClient.mockRejectedValue(new Error('auth failed with Bearer zyxwvuts98765432'));

    const { states } = await connect({ notes: { type: 'stdio', command: 'n' } });
    const { error } = states.notes as { error: string };

    expect(error).toContain('auth failed');
    expect(error).not.toContain('zyxwvuts98765432');
  });

  it('a failed tool listing only affects its own server', async () => {
    rec.createClient
      .mockResolvedValueOnce(fakeClient(new Error('listing exploded')))
      .mockResolvedValueOnce(fakeClient({ heartbeat: {} }));

    const { service, states } = await connect({
      flaky: { type: 'stdio', command: 'one' },
      steady: { type: 'stdio', command: 'two' },
    });

    expect(states.flaky).toMatchObject({ status: 'unavailable', error: 'could not retrieve tools from server' });
    expect(states.steady.status).toBe('available');
    expect(service.isValidToolName('heartbeat')).toBe(true);
  });

  it('replacing the config closes previous clients and drops their tools', async () => {
    const old = fakeClient({ legacy_tool: {} });
    rec.createClient.mockResolvedValueOnce(old);

    const { service } = await connect({ before: { type: 'stdio', command: 'b' } });
    expect(service.isValidToolName('legacy_tool')).toBe(true);

    const states = await service.updateConfig({ mcpServers: {} });

    expect(old.close).toHaveBeenCalledTimes(1);
    expect(states).toStrictEqual({});
    expect(service.isValidToolName('legacy_tool')).toBe(false);
  });

  it('rechecking reuses live clients and retries ones that never connected', async () => {
    const live = fakeClient({ heartbeat: {} });
    rec.createClient.mockResolvedValueOnce(live).mockRejectedValueOnce(new Error('spawn ENOENT'));

    const { service, states } = await connect({
      steady: { type: 'stdio', command: 'one' },
      down: { type: 'stdio', command: 'two' },
    });
    expect(states.down).toMatchObject({ status: 'unavailable', error: 'spawn ENOENT' });

    rec.createClient.mockRejectedValueOnce(new Error('spawn ENOENT again'));

    const again = await service.checkServersAvailabilities();

    expect(live.tools).toHaveBeenCalledTimes(2);
    expect(rec.createClient).toHaveBeenCalledTimes(3);
    expect(again.steady.status).toBe('available');
    expect(again.down).toMatchObject({ status: 'unavailable', error: 'could not connect to server' });
    expect(service.isValidToolName('heartbeat')).toBe(true);
  });

  it('a recheck forgets tools the server no longer lists', async () => {
    const shrinking = fakeClient({ heartbeat: {}, echo: {} });
    rec.createClient.mockResolvedValueOnce(shrinking);

    const { service } = await connect({ steady: { type: 'stdio', command: 'one' } });
    shrinking.tools.mockResolvedValueOnce({ heartbeat: {} } as unknown as AI.ToolSet);

    const states = await service.checkServersAvailabilities();

    expect(Object.keys((states.steady as { tools: AI.ToolSet }).tools)).toStrictEqual(['heartbeat']);
    expect(service.isValidToolName('heartbeat')).toBe(true);
    expect(service.isValidToolName('echo')).toBe(false);
  });

  it('getServerTools never exposes header or env values (property)', async () => {
    const secret = fc.stringMatching(/^[A-Za-z0-9]{12,20}$/);

    await fc.assert(
      fc.asyncProperty(secret, secret, async (headerValue, envValue) => {
        rec.createClient.mockResolvedValue(fakeClient({}));

        const { service } = await connect({
          h: { type: 'streamable-http', url: 'https://weather.example/mcp', headers: { 'X-Secret': headerValue } },
          e: { type: 'stdio', command: 'x', env: { SECRET: envValue } },
        });

        const dump = JSON.stringify(service.getServerTools());

        expect(dump).not.toContain(headerValue);
        expect(dump).not.toContain(envValue);
      }),
      { numRuns: 15 },
    );
  });
});
