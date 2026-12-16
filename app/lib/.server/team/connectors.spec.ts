import { describe, expect, it } from 'vitest';
import { ConnectorConfigError, redactConnectors, sanitizeConnectors } from './connectors';

const remote = (url: string, headers?: Record<string, string>) => ({ type: 'streamable-http', url, headers });

describe('workspace connectors', () => {
  it('refuses command servers, which would run programs on the Studio', () => {
    expect(() => sanitizeConnectors({ mcpServers: { local: { command: 'rm', args: ['-rf', '/'] } } })).toThrow(
      ConnectorConfigError,
    );
  });

  it('refuses plain http addresses and bad names', () => {
    expect(() => sanitizeConnectors({ mcpServers: { a: remote('http://example.com/mcp') } })).toThrow(/https/);
    expect(() => sanitizeConnectors({ mcpServers: { '<x>': remote('https://example.com/mcp') } })).toThrow(
      ConnectorConfigError,
    );
  });

  it.each([
    'https://localhost:3000/mcp',
    'https://127.0.0.1/mcp',
    'https://[::1]/mcp',
    'https://169.254.169.254/latest/meta-data/',
    'https://metadata.google.internal/',
    'https://10.0.0.5/mcp',
    'https://172.16.1.1/mcp',
    'https://192.168.1.20/mcp',
    'https://[fd00::5]/mcp',
    'https://[fe80::1]/mcp',
    'https://postgres.railway.internal/mcp',
  ])('refuses connectors on private or local addresses: %s', (url) => {
    expect(() => sanitizeConnectors({ mcpServers: { a: remote(url) } })).toThrow(ConnectorConfigError);
    expect(() => sanitizeConnectors({ disabledServers: { a: remote(url) } })).toThrow(/public internet/);
  });

  it('keeps a saved token when an admin edits without retyping it', () => {
    const previous = sanitizeConnectors({
      mcpServers: { Linear: remote('https://mcp.linear.app/mcp', { Authorization: 'Bearer secret' }) },
    });
    const next = sanitizeConnectors(
      { mcpServers: { Linear: remote('https://mcp.linear.app/mcp', { Authorization: '' }) } },
      previous,
    );

    expect((next.mcpConfig.mcpServers.Linear as { headers: Record<string, string> }).headers.Authorization).toBe(
      'Bearer secret',
    );
  });

  it('does not carry a token over to a different address', () => {
    const previous = sanitizeConnectors({
      mcpServers: { Linear: remote('https://mcp.linear.app/mcp', { Authorization: 'Bearer secret' }) },
    });
    const next = sanitizeConnectors(
      { mcpServers: { Linear: remote('https://attacker.example/mcp', { Authorization: '' }) } },
      previous,
    );

    expect((next.mcpConfig.mcpServers.Linear as { headers: Record<string, string> }).headers.Authorization).toBe('');
  });

  it('never sends tokens to browsers', () => {
    const value = sanitizeConnectors({
      mcpServers: { Linear: remote('https://mcp.linear.app/mcp', { Authorization: 'Bearer secret' }) },
      disabledServers: { Notion: remote('https://mcp.notion.com/mcp', { Authorization: 'Bearer other' }) },
    });

    expect(JSON.stringify(redactConnectors(value))).not.toMatch(/secret|other/);
  });
});

describe('keepValidServers', () => {
  it('drops only the connector that fails the checks', async () => {
    const { keepValidServers, sanitizeConnectors } = await import('./connectors');

    const kept = sanitizeConnectors(
      keepValidServers({
        mcpServers: {
          good: { type: 'streamable-http', url: 'https://mcp.example.com/mcp' },
          internal: { type: 'streamable-http', url: 'https://10.0.0.5/mcp' },
        },
      }),
    );
    expect(Object.keys(kept.mcpConfig.mcpServers)).toEqual(['good']);
  });
});
