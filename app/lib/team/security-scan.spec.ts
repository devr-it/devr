import { describe, expect, it } from 'vitest';
import { buildReport, checkBackend, fixPrompt, scanFiles } from './security-scan';

const enc = (text: string) => new TextEncoder().encode(text);

const jwt = (payload: object) =>
  `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify(payload)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.c2lnbmF0dXJlLXNpZ25hdHVyZQ`;

describe('release security check', () => {
  it('finds secrets in published files and never repeats them', () => {
    const anthropic = `sk-ant-api03-${'a'.repeat(40)}`;

    const findings = scanFiles([
      {
        path: 'assets/index.js',
        text: `const k="${anthropic}";\nconst db="postgres://app:hunter2@db.example.com:5432/x";\nconst s="${jwt({ role: 'service_role' })}";`,
      },
    ]);

    expect(findings.map((finding) => finding.rule).sort()).toEqual(
      ['anthropic-key', 'database-url', 'supabase-service-role'].sort(),
    );
    expect(findings.every((finding) => finding.severity === 'critical')).toBe(true);
    expect(JSON.stringify(findings)).not.toContain(anthropic);
    expect(JSON.stringify(findings)).not.toContain('hunter2');
    expect(findings.find((finding) => finding.rule === 'database-url')?.line).toBe(2);
  });

  it('accepts what is meant to be public', () => {
    const findings = scanFiles([
      {
        path: 'assets/index.js',
        text: `const anon="${jwt({ role: 'anon' })}"; const pk="pk_live_${'b'.repeat(24)}"; const url="https://x.supabase.co";`,
      },
    ]);

    expect(findings).toEqual([]);
  });

  it('flags .env files and source maps, and risky backend rules', () => {
    const report = buildReport(
      [
        { path: '.env', bytes: enc('A=1') },
        { path: 'assets/index.js.map', bytes: enc('{}') },
        { path: 'logo.png', bytes: enc(`sk-ant-api03-${'z'.repeat(40)}`) },
      ],
      {
        roles: ['admin', 'staff'],
        signup: { enabled: true, role: 'staff', firstUserRole: 'admin' },
        collections: {
          notes: { rules: { read: ['public'], create: ['users'], update: ['public'], delete: ['admin'] } },
        },
      } as never,
    );

    expect(report.critical).toBe(2);
    expect(report.findings.map((finding) => finding.rule)).toEqual(
      expect.arrayContaining(['env-file', 'public-write', 'source-map', 'public-read', 'first-user-role']),
    );
    expect(report.findings.some((finding) => finding.rule === 'anthropic-key')).toBe(false);
    expect(report.findings[0].severity).toBe('critical');
    expect(fixPrompt(report)).toContain('[critical] Environment file is published');
  });

  it('has nothing to say about a locked-down backend', () => {
    expect(
      checkBackend({
        roles: ['admin'],
        signup: { enabled: false },
        collections: {
          orders: { rules: { read: ['owner'], create: ['users'], update: ['owner'], delete: ['admin'] } },
        },
      } as never),
    ).toEqual([]);
  });
});
