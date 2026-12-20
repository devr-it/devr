import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from './secrets';
import type { TeamEnv } from './sql';

const env = { TEAM_SECRET_KEY: 'k'.repeat(40) } as TeamEnv;

async function sealIndependently(plaintext: string, context: string) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.TEAM_SECRET_KEY!), 'HKDF', false, [
    'deriveKey',
  ]);
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode('devr/team-secrets'),
      info: new TextEncoder().encode('aes-256-gcm v1'),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );

  const iv = crypto.getRandomValues(new Uint8Array(12));

  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
    key,
    new TextEncoder().encode(plaintext),
  );

  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

  return `v1.${b64(iv)}.${b64(new Uint8Array(data))}`;
}

describe('team secrets', () => {
  it('seals new secrets in the current format and opens them', async () => {
    const sealed = await encryptSecret(env, 'hello', 'ctx');

    expect(sealed.startsWith('v1.')).toBe(true);
    await expect(decryptSecret(env, sealed, 'ctx')).resolves.toBe('hello');
    await expect(decryptSecret(env, sealed, 'other')).rejects.toThrow();
  });

  it('opens secrets sealed by the documented format (as the app host writes and reads it)', async () => {
    await expect(decryptSecret(env, await sealIndependently('hello', 'ctx'), 'ctx')).resolves.toBe('hello');
  });
});
