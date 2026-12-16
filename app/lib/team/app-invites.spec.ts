import { describe, expect, it } from 'vitest';
import { inviteLink, inviteStatus } from './app-invites';

describe('app invites', () => {
  it('builds the link the app host answers', () => {
    expect(inviteLink('https://apps.example/orders/', 'abc_DEF-123')).toBe(
      'https://apps.example/orders/_api/auth/invite?token=abc_DEF-123',
    );
    expect(inviteLink('https://apps.example/_dev/orders', 'x')).toBe(
      'https://apps.example/_dev/orders/_api/auth/invite?token=x',
    );
    expect(inviteLink('https://orders--dev.apps.example.com/', 'x')).toBe(
      'https://orders--dev.apps.example.com/_api/auth/invite?token=x',
    );
  });

  it('works out the status of an invite', () => {
    const now = Date.parse('2026-12-14T12:00:00Z');
    const later = '2026-12-20T12:00:00Z';

    expect(inviteStatus({ expires_at: later }, now)).toBe('pending');
    expect(inviteStatus({ expires_at: '2026-12-14T11:59:59Z' }, now)).toBe('expired');
    expect(inviteStatus({ expires_at: later, revoked_at: '2026-12-14T10:00:00Z' }, now)).toBe('cancelled');
    expect(inviteStatus({ expires_at: later, accepted_at: '2026-12-14T10:00:00Z' }, now)).toBe('accepted');
  });
});
