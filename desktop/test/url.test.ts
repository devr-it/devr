import { describe, expect, it } from 'vitest';
import {
  findDeepLinkArg,
  interpretHealth,
  isAllowedInAppNavigation,
  isLocalOrPrivateHost,
  isSafeExternalUrl,
  parseDeepLink,
  resolveStudioPath,
  validateServerUrl,
} from '../src/main/url';

const SERVER = 'https://studio.example.com';

describe('validateServerUrl', () => {
  it('accepts any https URL and normalizes it', () => {
    expect(validateServerUrl('https://devr.example.com/')).toEqual({
      ok: true,
      url: 'https://devr.example.com',
      origin: 'https://devr.example.com',
      insecure: false,
    });
    expect(validateServerUrl('  https://Example.COM:8443/team/?x=1#y ')).toMatchObject({
      ok: true,
      url: 'https://example.com:8443/team',
      insecure: false,
    });
  });

  it('adds https:// when the scheme is missing for internet hosts', () => {
    expect(validateServerUrl('devr.example.com')).toMatchObject({ ok: true, url: 'https://devr.example.com' });
  });

  it('adds http:// when the scheme is missing for local hosts', () => {
    expect(validateServerUrl('localhost:5173')).toMatchObject({ ok: true, url: 'http://localhost:5173', insecure: true });
    expect(validateServerUrl('192.168.1.20:8080')).toMatchObject({ ok: true, insecure: true });
  });

  it.each([
    'http://localhost:5173',
    'http://127.0.0.1:3000',
    'http://127.5.5.5',
    'http://[::1]:3000',
    'http://10.0.0.4',
    'http://172.16.0.1',
    'http://172.31.255.255',
    'http://192.168.0.10:8080',
    'http://devr.local',
    'http://studio.office.local:5173',
    'http://app.localhost',
  ])('accepts http on a local or private address: %s', (url) => {
    expect(validateServerUrl(url)).toMatchObject({ ok: true, insecure: true });
  });

  it.each([
    'http://example.com',
    'http://172.15.0.1',
    'http://172.32.0.1',
    'http://192.169.0.1',
    'http://11.0.0.1',
    'http://8.8.8.8',
    'http://localhost.example.com',
    'http://local.example.com',
  ])('rejects http on a public address: %s', (url) => {
    const r = validateServerUrl(url);
    expect(r.ok).toBe(false);
  });

  it.each(['', '   ', 'ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'https://', 'not a url at all'])(
    'rejects invalid input: %j',
    (url) => {
      expect(validateServerUrl(url).ok).toBe(false);
    },
  );

  it('rejects credentials in the address', () => {
    expect(validateServerUrl('https://user:pass@example.com').ok).toBe(false);
  });
});

describe('isLocalOrPrivateHost', () => {
  it('does not treat lookalike hosts as private', () => {
    expect(isLocalOrPrivateHost('10.0.0.1.example.com')).toBe(false);
    expect(isLocalOrPrivateHost('192.168.1.300')).toBe(false);
    expect(isLocalOrPrivateHost('localhostx')).toBe(false);
  });
});

describe('navigation policy', () => {
  it('allows the server origin and listed sign-in hosts over https', () => {
    expect(isAllowedInAppNavigation('https://studio.example.com/apps/1', SERVER)).toBe(true);
    expect(isAllowedInAppNavigation('https://accounts.google.com/o/oauth2', SERVER)).toBe(true);
    expect(isAllowedInAppNavigation('http://accounts.google.com/', SERVER)).toBe(false);
  });

  it('sends other origins out', () => {
    expect(isAllowedInAppNavigation('https://studio.example.com.evil.com/', SERVER)).toBe(false);
    expect(isAllowedInAppNavigation('http://studio.example.com/', SERVER)).toBe(false);
    expect(isAllowedInAppNavigation('https://studio.example.com:444/', SERVER)).toBe(false);
    expect(isAllowedInAppNavigation('https://example.org/', SERVER)).toBe(false);
    expect(isAllowedInAppNavigation('file:///etc/hosts', SERVER)).toBe(false);
  });

  it('only hands web and mail links to the OS', () => {
    expect(isSafeExternalUrl('https://example.org')).toBe(true);
    expect(isSafeExternalUrl('mailto:a@b.c')).toBe(true);
    expect(isSafeExternalUrl('file:///Applications/Calculator.app')).toBe(false);
    expect(isSafeExternalUrl('smb://server/share')).toBe(false);
  });
});

describe('resolveStudioPath', () => {
  it('resolves paths on the server, keeping a base path', () => {
    expect(resolveStudioPath(SERVER, '/apps/1?tab=code')).toBe('https://studio.example.com/apps/1?tab=code');
    expect(resolveStudioPath('https://h.example.com/team', 'apps')).toBe('https://h.example.com/team/apps');
  });

  it('refuses anything that would leave the server', () => {
    expect(resolveStudioPath(SERVER, '//evil.com/x')).toBeNull();
    expect(resolveStudioPath(SERVER, 'https://evil.com')).toBeNull();
    expect(resolveStudioPath(SERVER, 'javascript:alert(1)')).toBeNull();
    expect(resolveStudioPath(SERVER, '\\\\evil.com')).toBeNull();
    expect(resolveStudioPath(SERVER, '/@evil.com')).toBe('https://studio.example.com/@evil.com');
  });
});

describe('parseDeepLink', () => {
  it('parses open links', () => {
    expect(parseDeepLink('devr://open/apps/123?tab=code')).toEqual({ kind: 'open', path: '/apps/123?tab=code' });
    expect(parseDeepLink('devr://apps/123')).toEqual({ kind: 'open', path: '/apps/123' });
    expect(parseDeepLink('devr://open')).toEqual({ kind: 'open', path: '/' });
  });

  it('never yields protocol-relative paths', () => {
    const link = parseDeepLink('devr://open//evil.com/x');
    expect(link).toEqual({ kind: 'open', path: '/evil.com/x' });
    expect(resolveStudioPath(SERVER, (link as { path: string }).path)).toBe('https://studio.example.com/evil.com/x');
  });

  it('parses connect links and validates the server', () => {
    expect(parseDeepLink('devr://connect?url=https%3A%2F%2Fdevr.acme.com%2F')).toEqual({
      kind: 'connect',
      url: 'https://devr.acme.com',
      insecure: false,
    });
    expect(parseDeepLink('devr://connect?url=http://192.168.1.5:5173')).toEqual({
      kind: 'connect',
      url: 'http://192.168.1.5:5173',
      insecure: true,
    });
    expect(parseDeepLink('devr://connect?url=http://evil.com')).toBeNull();
    expect(parseDeepLink('devr://connect?url=javascript:alert(1)')).toBeNull();
    expect(parseDeepLink('devr://connect')).toBeNull();
  });

  it('ignores other schemes and garbage', () => {
    expect(parseDeepLink('https://example.com/open')).toBeNull();
    expect(parseDeepLink('')).toBeNull();
    expect(parseDeepLink('devr://open/%E0%A4%A')).toBeNull();
  });

  it('finds the link in argv', () => {
    expect(findDeepLinkArg(['/Applications/Devr.exe', '--flag', 'devr://open/x'])).toBe('devr://open/x');
    expect(findDeepLinkArg(['app.exe'])).toBeNull();
  });
});

describe('interpretHealth', () => {
  it('accepts a healthy Devr answer', () => {
    expect(interpretHealth(200, { status: 'healthy', timestamp: 'x' }).ok).toBe(true);
    expect(interpretHealth(200, { status: 'healthy', product: 'Devr' }).ok).toBe(true);
  });

  it('rejects other products, errors and non-JSON', () => {
    expect(interpretHealth(200, { status: 'healthy', product: 'something-else' }).ok).toBe(false);
    expect(interpretHealth(200, { status: 'starting' }).ok).toBe(false);
    expect(interpretHealth(200, null).ok).toBe(false);
    expect(interpretHealth(404, null).ok).toBe(false);
    expect(interpretHealth(500, { status: 'healthy' }).ok).toBe(false);
  });
});
