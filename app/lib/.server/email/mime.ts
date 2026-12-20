/*
 * Building an email message (RFC 5322 + MIME) by hand: Devr sends a
 * multipart/alternative message with a plain-text and an HTML part, both
 * UTF-8 and quoted-printable, so it reads well in every client and survives
 * any relay. Kept free of I/O so every rule is unit tested.
 *
 * Header values never carry CR or LF (they are removed), so nothing a person
 * types (a name, an app name in a subject) can add a header.
 */

export interface Mailbox {
  /** Display name, e.g. "Devr"; may be empty. */
  name: string;
  address: string;
}

export interface MimeMessage {
  from: Mailbox;
  to: string;
  replyTo?: string | null;
  subject: string;
  text: string;
  html: string;

  /** Extra headers (List-Unsubscribe and friends). Names must be plain tokens. */
  headers?: Record<string, string>;

  /** Defaults to now. */
  date?: Date;

  /** Defaults to a random id at the sender's domain. */
  messageId?: string;

  /** Defaults to a random boundary. */
  boundary?: string;
}

const CRLF = '\r\n';
const ADDRESS = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]*$/;

/** True for a plain address we are willing to put on the envelope and in a header. */
export function isValidAddress(value: string): boolean {
  return value.length <= 254 && ADDRESS.test(value);
}

/** Removes anything that could end a header line or smuggle another one. */
export function stripLineBreaks(value: string): string {
  return value.replace(/[\r\n\u0000]+/g, ' ');
}

/**
 * "Devr <noreply@example.com>" or "noreply@example.com" into its parts; null when the
 * address part is not a valid address.
 */
export function parseMailbox(value: string): Mailbox | null {
  const raw = stripLineBreaks(value).trim();
  const angled = /^(.*)<([^<>]+)>$/.exec(raw);
  const name = angled ? angled[1].trim().replace(/^"(.*)"$/, '$1') : '';
  const address = (angled ? angled[2] : raw).trim();

  return isValidAddress(address) ? { name, address } : null;
}

const isAscii = (value: string) => /^[\x20-\x7e]*$/.test(value);

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function base64(bytes: Uint8Array): string {
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

/**
 * RFC 2047 encoded words ("=?UTF-8?B?...?=") for a header value that is not
 * plain ASCII. Each word stays within 75 characters and never splits a
 * character's bytes; words are separated by folding whitespace.
 */
export function encodeHeaderWords(value: string): string {
  const clean = stripLineBreaks(value);

  if (isAscii(clean)) {
    return clean;
  }

  // "=?UTF-8?B?" + "?=" is 12 characters; 75 - 12 = 63 base64 characters = 45 bytes at most (multiple of 3).
  const MAX_BYTES = 45;
  const words: string[] = [];

  let chunk: number[] = [];

  for (const char of clean) {
    const bytes = utf8(char);

    if (chunk.length + bytes.length > MAX_BYTES) {
      words.push(`=?UTF-8?B?${base64(Uint8Array.from(chunk))}?=`);
      chunk = [];
    }

    chunk.push(...bytes);
  }

  if (chunk.length) {
    words.push(`=?UTF-8?B?${base64(Uint8Array.from(chunk))}?=`);
  }

  return words.join(`${CRLF} `);
}

/** A display name for From/To: quoted when it has specials, encoded when it is not ASCII. */
export function formatMailbox({ name, address }: Mailbox): string {
  const clean = stripLineBreaks(name).trim();

  if (!clean) {
    return address;
  }

  if (!isAscii(clean)) {
    return `${encodeHeaderWords(clean)} <${address}>`;
  }

  if (/[()<>[\]:;@\\,."]/.test(clean)) {
    return `"${clean.replace(/["\\]/g, '\\$&')}" <${address}>`;
  }

  return `${clean} <${address}>`;
}

/**
 * Quoted-printable (RFC 2045) for a UTF-8 body: CRLF line ends, soft breaks
 * keep every line at 76 characters or fewer, trailing spaces are encoded.
 */
export function quotedPrintable(value: string): string {
  const lines = value.replace(/\r\n?/g, '\n').split('\n');

  return lines
    .map((line) => {
      const bytes = utf8(line);

      let out = '';
      let current = '';

      for (let index = 0; index < bytes.length; index++) {
        const byte = bytes[index];
        const isLast = index === bytes.length - 1;
        const printable = (byte >= 33 && byte <= 126 && byte !== 61) || ((byte === 32 || byte === 9) && !isLast);
        const piece = printable ? String.fromCharCode(byte) : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`;

        // 75 leaves room for the "=" soft break.
        if (current.length + piece.length > 75) {
          out += `${current}=${CRLF}`;
          current = '';
        }

        current += piece;
      }

      return out + current;
    })
    .join(CRLF);
}

/** RFC 5322 date, e.g. "Wed, 16 Dec 2026 09:30:00 +0000". */
export function formatDate(date: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (value: number) => String(value).padStart(2, '0');

  return (
    `${days[date.getUTCDay()]}, ${pad(date.getUTCDate())} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`
  );
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

export function newMessageId(fromAddress: string): string {
  const domain = fromAddress.split('@')[1] || 'localhost';
  return `<${randomHex(16)}@${domain}>`;
}

/** The full message, ready for SMTP DATA (before dot-stuffing). Lines end in CRLF. */
export function buildMessage(message: MimeMessage): string {
  const boundary = message.boundary ?? `devr-${randomHex(12)}`;
  const date = message.date ?? new Date();
  const messageId = message.messageId ?? newMessageId(message.from.address);

  if (!isValidAddress(message.to)) {
    throw new Error('Invalid recipient address');
  }

  const headers: [string, string][] = [
    ['From', formatMailbox(message.from)],
    ['To', message.to],
  ];

  const replyTo = message.replyTo ? parseMailbox(message.replyTo) : null;

  if (replyTo) {
    headers.push(['Reply-To', formatMailbox(replyTo)]);
  }

  headers.push(
    ['Subject', encodeHeaderWords(message.subject)],
    ['Date', formatDate(date)],
    ['Message-ID', messageId],
    ['MIME-Version', '1.0'],
  );

  for (const [name, value] of Object.entries(message.headers ?? {})) {
    if (HEADER_NAME.test(name)) {
      headers.push([name, encodeHeaderWords(value)]);
    }
  }

  headers.push(['Content-Type', `multipart/alternative; boundary="${boundary}"`]);

  const part = (type: string, body: string) =>
    [
      `--${boundary}`,
      `Content-Type: ${type}; charset=UTF-8`,
      'Content-Transfer-Encoding: quoted-printable',
      '',
      quotedPrintable(body),
    ].join(CRLF);

  return [
    ...headers.map(([name, value]) => `${name}: ${value}`),
    '',
    part('text/plain', message.text),
    part('text/html', message.html),
    `--${boundary}--`,
    '',
  ].join(CRLF);
}

/** SMTP transparency (RFC 5321 4.5.2): a line starting with "." gets a second one. */
export function dotStuff(data: string): string {
  return data
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join(CRLF);
}

/** "a•••@example.com": enough to tell rows apart, never the whole address. */
export function maskAddress(address: string): string {
  const [local, domain] = address.split('@');

  if (!domain) {
    return '•••';
  }

  return `${local.slice(0, 1)}•••@${domain}`;
}

/** Replaces every email address in a text (server replies, errors) with its masked form. */
export function maskAddressesIn(text: string): string {
  return text.replace(/[^\s<>()"',;:@]+@[^\s<>()"',;:@]+\.[A-Za-z]{2,}/g, (match) => maskAddress(match));
}
