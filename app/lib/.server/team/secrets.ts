import type { TeamEnv } from './sql';

/*
 * Encryption at rest for team-wide secrets (deploy tokens, per-environment
 * variables). AES-256-GCM with a key derived from TEAM_SECRET_KEY by HKDF, so
 * the database alone never reveals a secret.
 *
 * Format: "v1.<iv base64url>.<ciphertext+tag base64url>". The optional context
 * (e.g. "deploy:netlify") is bound as additional data, so a ciphertext copied
 * into another row fails to decrypt.
 *
 * Rotating TEAM_SECRET_KEY (see TEAM_MODE.md, "Rotating TEAM_SECRET_KEY"):
 *  1. Set the new key as TEAM_SECRET_KEY and the old one as
 *     TEAM_SECRET_KEY_PREVIOUS on the Studio, the app host and the worker.
 *     New secrets are sealed with the new key; old rows still open with the old.
 *  2. Run `node scripts/rotate-secret.mjs --dry-run`, then without --dry-run:
 *     it re-encrypts every row with the new key in one transaction.
 *  3. Remove TEAM_SECRET_KEY_PREVIOUS.
 */

const VERSION = 'v1';
const SALT = 'devr/team-secrets';
const MIN_KEY_LENGTH = 32;

export class SecretKeyMissingError extends Error {
  constructor() {
    super(`TEAM_SECRET_KEY is not set (or shorter than ${MIN_KEY_LENGTH} characters).`);
  }
}

export function hasSecretKey(env: TeamEnv): boolean {
  return typeof env.TEAM_SECRET_KEY === 'string' && env.TEAM_SECRET_KEY.length >= MIN_KEY_LENGTH;
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function deriveKey(secret: string, salt = SALT): Promise<CryptoKey> {
  const cacheKey = `${salt}:${secret}`;

  let key = keyCache.get(cacheKey);

  if (!key) {
    key = (async () => {
      const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, [
        'deriveKey',
      ]);

      return crypto.subtle.deriveKey(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: new TextEncoder().encode(salt),
          info: new TextEncoder().encode('aes-256-gcm v1'),
        },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      );
    })();
    keyCache.set(cacheKey, key);
  }

  return key;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));

  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function requireKey(env: TeamEnv): string {
  if (!hasSecretKey(env)) {
    throw new SecretKeyMissingError();
  }

  return env.TEAM_SECRET_KEY as string;
}

export async function encryptSecret(env: TeamEnv, plaintext: string, context = ''): Promise<string> {
  const key = await deriveKey(requireKey(env));
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
    key,
    new TextEncoder().encode(plaintext),
  );

  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

async function openWith(secret: string, sealed: string, context: string): Promise<string> {
  const [version, iv, ciphertext] = sealed.split('.');

  if (version !== VERSION || !iv || !ciphertext) {
    throw new Error('Unrecognized secret format');
  }

  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64Url(iv), additionalData: new TextEncoder().encode(context) },
    await deriveKey(secret),
    fromBase64Url(ciphertext),
  );

  return new TextDecoder().decode(plaintext);
}

/** The previous key while a rotation is under way, or null. */
function previousKey(env: TeamEnv): string | null {
  const value = env.TEAM_SECRET_KEY_PREVIOUS;
  return typeof value === 'string' && value.length >= MIN_KEY_LENGTH && value !== env.TEAM_SECRET_KEY ? value : null;
}

export async function decryptSecret(env: TeamEnv, sealed: string, context = ''): Promise<string> {
  const current = requireKey(env);

  try {
    return await openWith(current, sealed, context);
  } catch (error) {
    const previous = previousKey(env);

    if (!previous || (error instanceof Error && error.message === 'Unrecognized secret format')) {
      throw error;
    }

    // Not re-encrypted yet: the row is still sealed with the key being rotated away from.
    return openWith(previous, sealed, context);
  }
}

/** "sk-ant-…a1b2" style hint so people can tell secrets apart without seeing them. */
export function maskSecret(value: string): string {
  if (value.length <= 8) {
    return '••••';
  }

  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}
