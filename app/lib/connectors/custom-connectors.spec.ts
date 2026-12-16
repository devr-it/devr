import { describe, expect, it } from 'vitest';
import {
  authHeaderValue,
  connectorNames,
  EMPTY_CONNECTOR_FORM,
  formToServerConfig,
  hasErrors,
  listCustomConnectors,
  removeConnector,
  serverConfigToForm,
  setConnectorEnabled,
  upsertConnector,
  validateConnectorForm,
  validateConnectorUrl,
  type ConnectorServerSettings,
} from './custom-connectors';
import type { MCPServerTools } from '~/lib/services/mcpService';

const form = (overrides: Partial<typeof EMPTY_CONNECTOR_FORM>) => ({ ...EMPTY_CONNECTOR_FORM, ...overrides });

function settings(overrides: Partial<ConnectorServerSettings> = {}): ConnectorServerSettings & { maxLLMSteps: number } {
  return { mcpConfig: { mcpServers: {} }, disabledServers: {}, maxLLMSteps: 5, ...overrides };
}

describe('connector address', () => {
  it('accepts https addresses', () => {
    expect(validateConnectorUrl('https://mcp.linear.app/mcp')).toBeNull();
    expect(validateConnectorUrl('  https://example.com/sse  ')).toBeNull();
  });

  it('requires a full, secure address', () => {
    expect(validateConnectorUrl('')).toMatch(/Enter the server address/);
    expect(validateConnectorUrl('example.com/mcp')).toMatch(/full address/);
    expect(validateConnectorUrl('http://example.com/mcp')).toMatch(/https/);
    expect(validateConnectorUrl('ftp://example.com')).toMatch(/https/);
  });

  it('keeps sign-in details out of the address', () => {
    expect(validateConnectorUrl('https://user:secret@example.com/mcp')).toMatch(/Advanced/);
  });
});

describe('connector form', () => {
  it('needs a unique name', () => {
    const errors = validateConnectorForm(form({ name: 'linear', url: 'https://mcp.linear.app/mcp' }), ['Linear']);
    expect(errors.name).toMatch(/already have/);
    expect(validateConnectorForm(form({ name: ' ', url: 'https://a.dev/mcp' }), []).name).toMatch(/name/);
  });

  it('lets an edited connector keep its own name', () => {
    const errors = validateConnectorForm(
      form({ name: 'Linear', url: 'https://mcp.linear.app/mcp' }),
      ['Linear'],
      'Linear',
    );
    expect(hasErrors(errors)).toBe(false);
  });

  it('does not let a custom connector take a built-in name', () => {
    expect(validateConnectorForm(form({ name: 'browser-use-cloud', url: 'https://a.dev/mcp' }), []).name).toMatch(
      /built-in/,
    );
  });

  it('checks the header name only when a token is given', () => {
    expect(
      hasErrors(validateConnectorForm(form({ name: 'A', url: 'https://a.dev', authHeader: 'bad header' }), [])),
    ).toBe(false);
    expect(
      validateConnectorForm(form({ name: 'A', url: 'https://a.dev', authHeader: 'bad header', token: 't' }), [])
        .authHeader,
    ).toMatch(/header name/);
  });

  it('rejects a token that spans lines', () => {
    expect(validateConnectorForm(form({ name: 'A', url: 'https://a.dev', token: 'abc\nX-Evil: 1' }), []).token).toMatch(
      /single line/,
    );
  });
});

describe('form to MCP config', () => {
  it('uses streamable HTTP by default with no headers', () => {
    expect(formToServerConfig(form({ name: 'Linear', url: ' https://mcp.linear.app/mcp ' }))).toEqual({
      type: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
    });
  });

  it('uses SSE for addresses ending in /sse', () => {
    expect(formToServerConfig(form({ name: 'Old', url: 'https://example.com/sse/' })).type).toBe('sse');
  });

  it('sends a bare token as a Bearer Authorization header', () => {
    expect(formToServerConfig(form({ name: 'A', url: 'https://a.dev/mcp', token: ' abc123 ' }))).toEqual({
      type: 'streamable-http',
      url: 'https://a.dev/mcp',
      headers: { Authorization: 'Bearer abc123' },
    });
  });

  it('keeps a token that already has a scheme, and custom headers as typed', () => {
    expect(authHeaderValue('Authorization', 'Basic dXNlcjpwYXNz')).toBe('Basic dXNlcjpwYXNz');
    expect(
      formToServerConfig(form({ name: 'A', url: 'https://a.dev/mcp', authHeader: 'X-API-Key', token: 'k-1' })),
    ).toMatchObject({ headers: { 'X-API-Key': 'k-1' } });
  });

  it('round-trips a saved server back into the form', () => {
    const original = form({ name: 'Linear', url: 'https://mcp.linear.app/mcp', token: 'abc' });
    expect(serverConfigToForm('Linear', formToServerConfig(original))).toEqual(original);
  });
});

describe('saving connectors', () => {
  it('adds a connector switched on', () => {
    const next = upsertConnector(settings(), form({ name: ' Linear ', url: 'https://mcp.linear.app/mcp' }));
    expect(next.mcpConfig.mcpServers.Linear).toEqual({ type: 'streamable-http', url: 'https://mcp.linear.app/mcp' });
    expect(next.maxLLMSteps).toBe(5);
  });

  it('renames a connector without leaving the old one behind', () => {
    const start = upsertConnector(settings(), form({ name: 'Old', url: 'https://a.dev/mcp' }));
    const next = upsertConnector(start, form({ name: 'New', url: 'https://a.dev/mcp' }), 'Old');
    expect(Object.keys(next.mcpConfig.mcpServers)).toEqual(['New']);
  });

  it('switches a connector off and on without losing its details', () => {
    const start = upsertConnector(settings(), form({ name: 'A', url: 'https://a.dev/mcp', token: 't' }));
    const off = setConnectorEnabled(start, 'A', false);
    expect(off.mcpConfig.mcpServers.A).toBeUndefined();
    expect(off.disabledServers.A).toEqual(start.mcpConfig.mcpServers.A);

    const on = setConnectorEnabled(off, 'A', true);
    expect(on.mcpConfig.mcpServers.A).toEqual(start.mcpConfig.mcpServers.A);
    expect(on.disabledServers.A).toBeUndefined();
  });

  it('removes a connector whether it is on or off', () => {
    const start = setConnectorEnabled(
      upsertConnector(
        upsertConnector(settings(), form({ name: 'A', url: 'https://a.dev' })),
        form({ name: 'B', url: 'https://b.dev' }),
      ),
      'B',
      false,
    );

    const next = removeConnector(removeConnector(start, 'A'), 'B');
    expect(next.mcpConfig.mcpServers).toEqual({});
    expect(next.disabledServers).toEqual({});
  });
});

describe('connector list', () => {
  const base = settings({
    mcpConfig: {
      mcpServers: {
        Linear: { type: 'streamable-http', url: 'https://mcp.linear.app/mcp' },
        broken: { type: 'sse', url: 'https://down.example.com/sse' },
        'browser-use-cloud': { type: 'streamable-http', url: 'https://api.browser-use.com/v3/mcp' },
        local: { type: 'stdio', command: 'npx', args: ['-y', 'server'] },
      },
    },
    disabledServers: { Notion: { type: 'streamable-http', url: 'https://mcp.notion.com/mcp' } },
  });

  const serverTools = {
    Linear: { status: 'available', tools: { create_issue: {}, list_issues: {} } },
    broken: { status: 'unavailable', error: 'could not retrieve tools from server' },
  } as unknown as MCPServerTools;

  it('shows status and tool counts, hides built-in servers, and sorts by name', () => {
    const rows = listCustomConnectors(base, serverTools);

    expect(rows.map((row) => row.name)).toEqual(['broken', 'Linear', 'local', 'Notion']);
    expect(rows.find((row) => row.name === 'Linear')).toMatchObject({
      status: 'connected',
      toolCount: 2,
      enabled: true,
    });
    expect(rows.find((row) => row.name === 'broken')).toMatchObject({ status: 'unavailable', toolCount: 0 });
    expect(rows.find((row) => row.name === 'Notion')).toMatchObject({ status: 'off', enabled: false });
    expect(rows.find((row) => row.name === 'local')).toMatchObject({ editable: false, address: 'npx -y server' });
  });

  it('shows every switched-on connector as checking during a check', () => {
    const rows = listCustomConnectors(base, serverTools, true);
    expect(rows.filter((row) => row.enabled).every((row) => row.status === 'checking')).toBe(true);
  });

  it('lists names for the duplicate check without built-in servers', () => {
    expect(connectorNames(base).sort()).toEqual(['Linear', 'Notion', 'broken', 'local']);
  });
});
