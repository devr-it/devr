/*
 * Password hashing with PBKDF2-SHA256 from the standard Web Crypto API, so it
 * runs the same in the browser preview and on a real server. Stored as
 * "pbkdf2-sha256$<iterations>$<salt base64>$<hash base64>", so the cost can be
 * raised later without breaking existing accounts. Do not change this file to
 * store or compare passwords any other way.
 */

const ITERATIONS = 600_000; // OWASP's recommendation for PBKDF2-HMAC-SHA256
const KEY_BITS = 256;
const SCHEME = 'pbkdf2-sha256';

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromBase64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));

async function derive(password: string, salt: Uint8Array, iterations: number, bits: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, bits);

  return new Uint8Array(derived);
}

/** Compares every byte, so how long it takes does not reveal where two hashes differ. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }

  let difference = 0;

  for (let index = 0; index < a.length; index++) {
    difference |= a[index] ^ b[index];
  }

  return difference === 0;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITERATIONS, KEY_BITS);

  return [SCHEME, ITERATIONS, toBase64(salt), toBase64(hash)].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iterationsText, saltText, hashText] = stored.split('$');
  const iterations = Number(iterationsText);

  // Bounded so a damaged row can never make one sign-in take unbounded time.
  if (
    scheme !== SCHEME ||
    !Number.isInteger(iterations) ||
    iterations < 100_000 ||
    iterations > 5_000_000 ||
    !saltText ||
    !hashText
  ) {
    return false;
  }

  const expected = fromBase64(hashText);

  if (expected.length < 16 || expected.length > 64) {
    return false;
  }

  const actual = await derive(password, fromBase64(saltText), iterations, expected.length * 8);

  return sameBytes(actual, expected);
}

/** A real hash to compare against when the email is unknown, so timing does not reveal which emails exist. */
export const DUMMY_HASH = await hashPassword(toBase64(crypto.getRandomValues(new Uint8Array(16))));
