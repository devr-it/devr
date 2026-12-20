/*
 * Password hashing with PBKDF2-SHA256 from WebCrypto, which workerd provides
 * natively. Workers cap PBKDF2 at 100,000 iterations, so that is the cost used.
 * Stored format: pbkdf2$<iterations>$<salt b64>$<hash b64>
 */

const ITERATIONS = 100_000;
const KEY_BYTES = 32;

function toBase64(bytes: Uint8Array): string {
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);

  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    key,
    KEY_BYTES * 8,
  );

  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITERATIONS);

  return `pbkdf2$${ITERATIONS}$${toBase64(salt)}$${toBase64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iterationText, saltText, hashText] = stored.split('$');
  const iterations = Number(iterationText);

  if (scheme !== 'pbkdf2' || !Number.isInteger(iterations) || !saltText || !hashText) {
    return false;
  }

  const expected = fromBase64(hashText);
  const actual = await derive(password, fromBase64(saltText), iterations);

  return constantTimeEqual(actual, expected);
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }

  let diff = 0;

  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }

  return diff === 0;
}

export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));

  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const MIN_PASSWORD_LENGTH = 10;

/*
 * People who joined with Google or GitHub have no password. The column is required, so they get a
 * value no password can ever match (not a pbkdf2 hash, and random). "Forgot password?" sets a real one.
 */
const NO_PASSWORD_PREFIX = 'none$';

export function unusablePasswordHash(): string {
  return `${NO_PASSWORD_PREFIX}${randomToken()}`;
}

export function hasUsablePassword(stored: string | null | undefined): boolean {
  return typeof stored === 'string' && stored.startsWith('pbkdf2$');
}
