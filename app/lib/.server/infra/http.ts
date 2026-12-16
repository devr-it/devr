/*
 * HTTP helpers shared by the Railway and GitHub clients. The transport is
 * injected so tests run against fakes and never reach a real API.
 */

import { redactSecrets, redactValue } from '../../../utils/redact.ts';

export type HttpTransport = (input: string, init?: RequestInit) => Promise<Response>;

export type Sleep = (ms: number) => Promise<void>;

export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface InfraLogger {
  warn(message: string, detail?: Record<string, unknown>): void;
  error(message: string, detail?: Record<string, unknown>): void;
}

// Redacted here as well as by the console hook, so a key in a detail never reaches a log even without it.
export const consoleLogger: InfraLogger = {
  warn: (message, detail) => console.warn(redactSecrets(message), redactValue(detail ?? {})),
  error: (message, detail) => console.error(redactSecrets(message), redactValue(detail ?? {})),
};

export const silentLogger: InfraLogger = { warn: () => undefined, error: () => undefined };

/** Reads a JSON body with a size cap, so a misbehaving provider cannot exhaust memory. */
export async function readJson(response: Response, limit = 2_000_000): Promise<unknown> {
  const text = await readText(response, limit);

  if (!text) {
    return null;
  }

  return JSON.parse(text) as unknown;
}

export async function readText(response: Response, limit = 2_000_000): Promise<string> {
  const reader = response.body?.getReader();

  if (!reader) {
    return '';
  }

  const chunks: Uint8Array[] = [];

  let size = 0;

  try {
    for (;;) {
      const part = await reader.read();

      if (part.done) {
        break;
      }

      size += part.value.length;

      if (size > limit) {
        throw new Error('Response too large');
      }

      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  const bytes = new Uint8Array(size);

  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }

  return new TextDecoder().decode(bytes);
}

/** Base64 of UTF-8 text or raw bytes, without Buffer (workerd has none). */
export function toBase64(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;

  let binary = '';

  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }

  return btoa(binary);
}

/** Random URL-safe secret from Web Crypto (passwords for new databases). */
export function randomSecret(bytes = 24): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes));

  return toBase64(values).replace(/\+/g, 'A').replace(/\//g, 'B').replace(/=+$/, '');
}

/** Short stable reference for an id, so provider ids never reach the browser. */
export async function opaqueRef(...parts: string[]): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\u0000')));

  return [...new Uint8Array(digest).slice(0, 8)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
