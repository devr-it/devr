import { describe, expect, it } from 'vitest';
import { describeBrowser, diagnosticsMarkdown, helpLinks, originOnly, type HelpReport } from './help';

const report: HelpReport = {
  version: '1.0.4',
  commit: 'abc123def456',
  teamMode: true,
  isAdmin: true,
  checkedAt: '2026-12-15T10:00:00.000Z',
  checks: [
    { id: 'database', label: 'Studio database', status: 'ok', detail: 'Answering (3 ms).' },
    { id: 'apphost', label: 'App host', status: 'problem', detail: 'Not reachable from the Studio.' },
    { id: 'worker', label: 'Background worker', status: 'off', detail: 'No heartbeat yet.' },
  ],
  aiProviders: [
    { name: 'OpenRouter', configured: false, source: 'none' },
    { name: 'Anthropic (Claude)', configured: true, source: 'saved' },
  ],
  connectors: { enabled: 2, disabled: 1 },
  hosting: [{ label: 'Railway', connected: false, missing: ['Railway token'] }],
  recentErrors: [
    {
      at: '2026-12-15T09:59:00.000Z',
      source: 'server',
      message:
        'Provider said: invalid x-api-key sk-ant-api03-abcdefghijklmnopqrstuvwxyz at postgres://devr:hunter2pass@db:5432/x',
    },
  ],
};

describe('diagnostics markdown', () => {
  const text = diagnosticsMarkdown(report, {
    browser: 'Chrome 131 on macOS',
    studioUrl: 'https://studio.example.com/settings/help?token=secret-value-123',
  });

  it('has the fields the bug report asks for', () => {
    expect(text).toContain('### Devr diagnostics');
    expect(text).toContain('Version: 1.0.4 (commit abc123def456)');
    expect(text).toContain('Browser: Chrome 131 on macOS');
    expect(text).toContain('App host: PROBLEM');
    expect(text).toContain('Anthropic (Claude): yes (saved)');
    expect(text).toContain('OpenRouter: no');
    expect(text).toContain('2 on, 1 off');
    expect(text).toContain('Railway: not connected (missing: Railway token)');
  });

  it('never carries keys, passwords or URL paths', () => {
    expect(text).toContain('Studio URL: https://studio.example.com');
    expect(text).not.toContain('secret-value-123');
    expect(text).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(text).not.toContain('hunter2pass');
    expect(text).toContain('[REDACTED]');
  });

  it('leaves admin-only parts out for members', () => {
    const member = diagnosticsMarkdown(
      { ...report, isAdmin: false, connectors: null, hosting: null, recentErrors: null },
      { browser: 'Firefox 133 on Linux', studioUrl: 'http://localhost:5173' },
    );

    expect(member).not.toContain('Connectors');
    expect(member).not.toContain('Recent server errors');
  });
});

describe('help helpers', () => {
  it('names browsers plainly', () => {
    expect(
      describeBrowser(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toBe('Chrome 131 on macOS');
    expect(describeBrowser('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe(
      'Firefox 133 on Linux',
    );
    expect(describeBrowser('')).toBe('Unknown browser on unknown system');
  });

  it('keeps only the origin of an address', () => {
    expect(originOnly('https://user:pw@example.com/a?b=c')).toBe('https://example.com');
    expect(originOnly('not a url')).toBe('unknown');
  });

  it('links to the bug template the diagnostics are for', () => {
    expect(helpLinks('https://github.com/devr-it/devr').newBug).toBe(
      'https://github.com/devr-it/devr/issues/new?template=bug_report.yml',
    );
  });
});
