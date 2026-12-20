import { describe, expect, it } from 'vitest';
import {
  buildMessage,
  dotStuff,
  encodeHeaderWords,
  formatDate,
  formatMailbox,
  maskAddress,
  maskAddressesIn,
  parseMailbox,
  quotedPrintable,
} from './mime';

function decodeWords(value: string): string {
  return value
    .split(/\r\n /)
    .map((word) => {
      const match = /^=\?UTF-8\?B\?(.*)\?=$/.exec(word);
      return match ? new TextDecoder().decode(Uint8Array.from(atob(match[1]), (char) => char.charCodeAt(0))) : word;
    })
    .join('');
}

function decodeQuotedPrintable(value: string): string {
  const joined = value.replace(/=\r\n/g, '');
  const bytes: number[] = [];

  for (let index = 0; index < joined.length; index++) {
    if (joined[index] === '=') {
      bytes.push(parseInt(joined.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(joined.charCodeAt(index));
    }
  }

  return new TextDecoder().decode(Uint8Array.from(bytes)).replace(/\r\n/g, '\n');
}

describe('MIME headers', () => {
  it('leaves plain ASCII alone', () => {
    expect(encodeHeaderWords('Reset your Devr password')).toBe('Reset your Devr password');
  });

  it('encodes non-ASCII subjects as RFC 2047 words that decode back exactly', () => {
    const subject = 'Welcome to Devr — café ☕ مرحبا';
    const encoded = encodeHeaderWords(subject);

    expect(encoded).toMatch(/^=\?UTF-8\?B\?/);
    expect(decodeWords(encoded)).toBe(subject);
  });

  it('keeps every encoded word within 75 characters and never splits a character', () => {
    const subject = 'ü'.repeat(40) + '😀'.repeat(20) + ' مرحبا بكم في Devr';
    const encoded = encodeHeaderWords(subject);

    for (const word of encoded.split('\r\n ')) {
      expect(word.length).toBeLessThanOrEqual(75);
    }

    expect(decodeWords(encoded)).toBe(subject);
  });

  it('removes line breaks so a value cannot add a header', () => {
    expect(encodeHeaderWords('Hi\r\nBcc: someone@example.test')).toBe('Hi Bcc: someone@example.test');
  });

  it('formats mailboxes: plain, quoted when needed, encoded when not ASCII', () => {
    expect(formatMailbox({ name: 'Devr', address: 'noreply@example.com' })).toBe('Devr <noreply@example.com>');
    expect(formatMailbox({ name: '', address: 'noreply@example.com' })).toBe('noreply@example.com');
    expect(formatMailbox({ name: 'Devr, Inc.', address: 'a@example.com' })).toBe('"Devr, Inc." <a@example.com>');
    expect(formatMailbox({ name: 'Zoë', address: 'a@example.com' })).toMatch(/^=\?UTF-8\?B\?.+\?= <a@example\.com>$/);
  });

  it('parses a sender and refuses an invalid one', () => {
    expect(parseMailbox('Devr <noreply@devr.it>')).toEqual({ name: 'Devr', address: 'noreply@devr.it' });
    expect(parseMailbox('"Devr Team" <team@example.com>')).toEqual({ name: 'Devr Team', address: 'team@example.com' });
    expect(parseMailbox('noreply@example.com')).toEqual({ name: '', address: 'noreply@example.com' });
    expect(parseMailbox('Devr <not an address>')).toBeNull();
    expect(parseMailbox('a@example.test>\r\nBcc: x@example.test')).toBeNull();
  });

  it('writes the date as RFC 5322 in UTC', () => {
    expect(formatDate(new Date('2026-01-05T07:08:09Z'))).toBe('Mon, 05 Jan 2026 07:08:09 +0000');
  });
});

describe('quoted-printable bodies', () => {
  it('keeps lines at 76 characters or fewer and round-trips UTF-8', () => {
    const text = `${'A long line of words that goes on and on '.repeat(6)}\nArabic: مرحبا\nEmoji: 🎉 = done   `;
    const encoded = quotedPrintable(text);

    for (const line of encoded.split('\r\n')) {
      expect(line.length).toBeLessThanOrEqual(76);
    }

    expect(decodeQuotedPrintable(encoded)).toBe(text);
    expect(encoded).toContain('=3D');
    expect(encoded).toMatch(/=20$/m);
  });
});

describe('the whole message', () => {
  const build = (overrides: Partial<Parameters<typeof buildMessage>[0]> = {}) =>
    buildMessage({
      from: { name: 'Devr', address: 'noreply@example.com' },
      to: 'person@example.test',
      replyTo: 'help@example.com',
      subject: 'Your café is ready',
      text: 'Plain words.',
      html: '<p>HTML words.</p>',
      headers: { 'List-Unsubscribe': '<https://example.com/u>', 'Bad Header': 'x' },
      ...overrides,
    });

  it('has the headers mail clients expect, and both parts', () => {
    const message = build();
    const [head] = message.split('\r\n\r\n');

    expect(head).toMatch(/^From: Devr <noreply@example\.com>\r\n/);
    expect(head).toContain('\r\nTo: person@example.test\r\n');
    expect(head).toContain('\r\nReply-To: help@example.com\r\n');
    expect(head).toMatch(/\r\nSubject: =\?UTF-8\?B\?/);
    expect(head).toMatch(/\r\nDate: \w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} \+0000\r\n/);
    expect(head).toMatch(/\r\nMessage-ID: <[0-9a-f]{32}@example\.com>\r\n/);
    expect(head).toContain('\r\nMIME-Version: 1.0\r\n');
    expect(head).toContain('\r\nList-Unsubscribe: <https://example.com/u>\r\n');
    expect(head).not.toContain('Bad Header');
    expect(head).toMatch(/Content-Type: multipart\/alternative; boundary="devr-[0-9a-f]{24}"$/);
    expect(message).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(message).toContain('Content-Type: text/html; charset=UTF-8');
    expect(message.indexOf('text/plain')).toBeLessThan(message.indexOf('text/html'));
    expect(message).not.toMatch(/[^\r]\n/);
  });

  it('refuses an invalid recipient', () => {
    expect(() => build({ to: 'person@example.test\r\nBcc: other@example.test' })).toThrow(/recipient/);
  });
});

describe('dot-stuffing and masking', () => {
  it('doubles a leading dot on every line', () => {
    expect(dotStuff('a\r\n.b\r\n..c\r\n.')).toBe('a\r\n..b\r\n...c\r\n..');
  });

  it('masks addresses for logs and admin lists', () => {
    expect(maskAddress('sara@example.com')).toBe('s•••@example.com');
    expect(maskAddressesIn('550 <sara@example.com> unknown; cc ops@example.org')).toBe(
      '550 <s•••@example.com> unknown; cc o•••@example.org',
    );
  });
});
