import { describe, expect, it } from 'vitest';
import { renderEmail, safeUrl } from './layout';
import {
  appInviteEmail,
  memberRemovedEmail,
  passwordChangedEmail,
  passwordResetEmail,
  roleChangedEmail,
  teamInviteEmail,
  testEmail,
  welcomeEmail,
} from './templates';

/*
 * The emails' words and markup: every value escaped, links in both parts,
 * the brand frame (logo, footer, dark mode), and the unsubscribe links only
 * on optional mail.
 */

const studioUrl = 'https://studio.example.com';
const link = 'https://studio.example.com/invite/tok_123?x=1&y=2';

const all = [
  teamInviteEmail({ inviterName: 'Mona', role: 'admin', link, expiresDays: 7 }),
  welcomeEmail({ name: 'Sara Ali', studioUrl: 'https://studio.example.com/' }),
  passwordResetEmail({ link, minutes: 30 }),
  passwordChangedEmail({
    name: 'Sara',
    when: 'December 16, 2026 at 9:30 AM UTC',
    forgotUrl: 'https://studio.example.com/forgot',
  }),
  memberRemovedEmail({ name: 'Sara', studioUrl }),
  roleChangedEmail({ name: 'Sara', role: 'admin', studioUrl: 'https://studio.example.com/' }),
  appInviteEmail({
    appName: 'Orders',
    inviterName: 'Mona',
    role: 'staff',
    link: 'https://orders.apps.example.com/_invite/tok',
    expiresDays: 7,
    studioUrl,
  }),
  testEmail({
    name: 'Sara',
    transport: 'SMTP · smtp.gmail.com:465 (TLS)',
    from: 'Devr <noreply@example.com>',
    studioUrl,
  }),
];

describe('email templates', () => {
  it('each has a subject, an HTML part in the Devr frame and a plain-text part', () => {
    for (const email of all) {
      expect(email.subject.length).toBeGreaterThan(5);
      expect(email.html).toMatch(/^<!DOCTYPE html>/);
      expect(email.html).toContain('src="https://studio.example.com/icon-512.png"');
      expect(email.html).toContain('prefers-color-scheme: dark');
      expect(email.html).toContain('role="presentation"');
      expect(email.html).toContain('href="https://studio.example.com"');
      expect(email.text).toContain('Devr · https://studio.example.com');
      expect(email.html + email.text).not.toContain('devr.it');
      expect(email.text).not.toMatch(/<\/?(p|a|table|td|div|strong|br|h1)\b/i);
    }
  });

  it('puts the action link in both parts, escaped in HTML', () => {
    const invite = all[0];

    expect(invite.subject).toBe('Mona invited you to Devr');
    expect(invite.text).toContain(link);
    expect(invite.html).toContain('https://studio.example.com/invite/tok_123?x=1&#38;y=2');
    expect(invite.html).not.toContain('x=1&y=2');
  });

  it('escapes names and app names', () => {
    const email = appInviteEmail({
      appName: 'Orders <b>',
      inviterName: '<script>alert(1)</script>',
      role: 'staff',
      link,
      expiresDays: 7,
      studioUrl,
    });

    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('Orders &#60;b&#62;');
    expect(email.text).toContain('Orders <b>');
  });

  it('says how long a reset link lasts, and how to react to an unexpected change', () => {
    expect(passwordResetEmail({ link, minutes: 30 }).text).toMatch(/expires in 30 minutes/);
    expect(all[3].text).toContain('https://studio.example.com/forgot');
  });

  it('shows unsubscribe and preferences links only when given (optional mail)', () => {
    const optional = renderEmail({
      subject: 's',
      preheader: 'p',
      heading: 'h',
      blocks: [{ type: 'p', text: 'x' }],
      unsubscribeUrl: 'https://studio.example.com/email/unsubscribe?t=abc',
      preferencesUrl: 'https://studio.example.com/settings/account#email',
    });

    expect(optional.html).toContain('>Unsubscribe</a>');
    expect(optional.text).toContain('Unsubscribe: https://studio.example.com/email/unsubscribe?t=abc');
    expect(optional.text).toContain('Email preferences: https://studio.example.com/settings/account#email');

    for (const email of all) {
      expect(email.html).not.toContain('Unsubscribe');
    }
  });

  it('only links to http(s) addresses', () => {
    expect(safeUrl('javascript:alert(1)')).toBe('#');
    expect(safeUrl('https://example.com/a b')).toBe('https://example.com/a%20b');
  });
});
