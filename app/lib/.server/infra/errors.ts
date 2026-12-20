/*
 * Errors raised by the infrastructure layer (Railway, GitHub, provisioning).
 *
 * The message is always safe to show to a person and to store in the database:
 * it never carries a provider's raw message, a request body, a header or a
 * token. `retryable` tells the job runner whether trying again later can help.
 *
 * This folder is loaded by both the Studio (workerd) and the worker (plain Node
 * with type stripping), so it only uses erasable TypeScript: no enums, no
 * parameter properties, `import type` for types and `.ts` on relative imports.
 */

export type InfraErrorCode =
  | 'temporary' // the provider was briefly unavailable; safe to try again
  | 'provider' // the provider refused or failed the request
  | 'reconciliation_required' // a step has an uncertain outcome; a person must look
  | 'ownership' // the resource is not ours (marker mismatch)
  | 'configuration' // keys missing or invalid
  | 'conflict' // the resource already exists and is someone else's
  | 'not_found'
  | 'limit'
  | 'invalid';

const NOT_RETRYABLE: ReadonlySet<InfraErrorCode> = new Set([
  'reconciliation_required',
  'ownership',
  'configuration',
  'conflict',
  'limit',
  'invalid',
]);

export class InfraError extends Error {
  readonly code: InfraErrorCode;
  readonly retryable: boolean;
  readonly status: number;

  constructor(code: InfraErrorCode, message: string, options: { retryable?: boolean; status?: number } = {}) {
    super(message);
    this.name = 'InfraError';
    this.code = code;
    this.retryable = options.retryable ?? !NOT_RETRYABLE.has(code);
    this.status =
      options.status ?? (code === 'not_found' ? 404 : code === 'limit' ? 429 : code === 'invalid' ? 400 : 502);
  }
}

/** A safe, short message for any error: InfraError messages as they are, everything else generic. */
export function safeMessage(error: unknown, fallback = 'Something went wrong while setting up your app.'): string {
  return error instanceof InfraError ? error.message : fallback;
}

/**
 * Requests go out with redirect: 'manual' (the only safe option Cloudflare Workers accept), so a redirect arrives as
 * a 3xx response. Refuse it rather than follow it: a token must never be sent on to another address.
 */
export function refuseRedirect(response: Response, service: string): void {
  if (response.status >= 300 && response.status < 400) {
    void response.body?.cancel().catch(() => undefined);
    throw new InfraError('provider', `${service} answered with an unexpected redirect, so Devr stopped.`);
  }
}
