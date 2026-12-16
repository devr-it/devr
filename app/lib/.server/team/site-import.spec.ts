import { describe, expect, it } from 'vitest';
import { isAllowedUrl } from './site-import';

describe('isAllowedUrl', () => {
  it('allows public websites', () => {
    expect(isAllowedUrl('https://example.com/brand')?.hostname).toBe('example.com');
    expect(isAllowedUrl('http://www.example.co.uk')).not.toBeNull();
  });

  it.each([
    'http://localhost:3000',
    'http://127.0.0.1',
    'http://127.1',
    'http://2130706433',
    'http://0x7f000001',
    'http://10.0.0.5',
    'http://172.20.1.1',
    'http://192.168.1.1',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1',
    'http://[::1]',
    'http://[fd00::1]',
    'http://postgres.railway.internal',
    'http://printer.local',
    'http://intranet',
    'https://user:pass@example.com',
    'https://example.com:5432',
    'file:///etc/passwd',
    'ftp://example.com',
    'not a url',
  ])('blocks %s', (url) => {
    expect(isAllowedUrl(url)).toBeNull();
  });
});
