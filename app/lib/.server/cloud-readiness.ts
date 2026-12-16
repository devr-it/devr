import { ApiError } from '~/lib/.server/api/errors';
import { setByEnvironment } from '~/lib/.server/team/workspace-keys';
import { editionName } from '~/lib/edition';
import { hasUsableValue } from '~/lib/team/workspace-keys';
import { createScopedLogger } from '~/utils/logger';

/*
 * Whether a Devr Cloud server has what it needs to run: at least one of the
 * platform's AI keys and, for the active Stripe mode, the secret key and the
 * webhook signing secret. Everything here reads names and presence only; a
 * value is never logged, returned or sent to the browser.
 *
 * Community never needs any of it: every check here is Cloud-only.
 * scripts/cloud-readiness.mjs repeats these names for a shell check (a test
 * keeps the two lists equal).
 */

const logger = createScopedLogger('cloud-readiness');

/** The platform's AI keys in Cloud: the routed services' keys, read from the server environment only. */
export const PLATFORM_AI_KEY_NAMES = ['ANTHROPIC_API_KEY', 'OPEN_ROUTER_API_KEY', 'OPENAI_API_KEY'] as const;

export interface StripeEnvNames {
  mode: 'test' | 'live';
  secretKey: string;
  webhookSecret: string;
  publishableKey: string;
}

/**
 * The Stripe variable names for the active mode:
 * DEVR_STRIPE_MODE=test → STRIPE_TEST_*, otherwise STRIPE_*.
 */
export function stripeEnvNames(env: Record<string, unknown>): StripeEnvNames {
  const mode = typeof env.DEVR_STRIPE_MODE === 'string' && env.DEVR_STRIPE_MODE.trim().toLowerCase() === 'test';
  const prefix = mode ? 'STRIPE_TEST_' : 'STRIPE_';

  return {
    mode: mode ? 'test' : 'live',
    secretKey: `${prefix}SECRET_KEY`,
    webhookSecret: `${prefix}WEBHOOK_SECRET`,
    publishableKey: `${prefix}PUBLISHABLE_KEY`,
  };
}

/** What /api/health reports in Cloud: presence only. */
export interface CloudHealth {
  aiKeys: boolean;
  stripe: boolean;
  webhook: boolean;
}

export interface CloudReadiness extends CloudHealth {
  ready: boolean;

  /** One line per missing piece, naming the variables (never their values). */
  missing: string[];
}

function processEnv(): Record<string, unknown> {
  return typeof process !== 'undefined' && process.env ? (process.env as Record<string, unknown>) : {};
}

/** Set on the server itself: the Worker's environment (not a key saved on the Workspace keys page) or the process's. */
function setOnServer(env: Record<string, unknown>, name: string): boolean {
  return setByEnvironment(env, name) || hasUsableValue(processEnv()[name]);
}

/** Stripe keys come from the request environment only, like the Stripe client reads them (app/cloud). */
const setForStripe = (env: Record<string, unknown>, name: string) =>
  typeof env[name] === 'string' && (env[name] as string).trim().length > 0;

/** What a Cloud server has and lacks. Meaningful for Cloud only; Community callers skip it. */
export function cloudReadiness(env: Record<string, unknown>): CloudReadiness {
  const names = stripeEnvNames(env);
  const aiKeys = PLATFORM_AI_KEY_NAMES.some((name) => setOnServer(env, name));
  const stripe = setForStripe(env, names.secretKey);
  const webhook = setForStripe(env, names.webhookSecret);
  const missing: string[] = [];

  if (!aiKeys) {
    missing.push(`An AI key: ${PLATFORM_AI_KEY_NAMES.join(', ')} (at least one)`);
  }

  if (!stripe) {
    missing.push(names.secretKey);
  }

  if (!webhook) {
    missing.push(names.webhookSecret);
  }

  return { aiKeys, stripe, webhook, ready: aiKeys && stripe && webhook, missing };
}

/** The `cloud` object /api/health adds in Cloud; null in Community. */
export function cloudHealth(env: Record<string, unknown>): CloudHealth | null {
  if (editionName(env) !== 'cloud') {
    return null;
  }

  const { aiKeys, stripe, webhook } = cloudReadiness(env);

  return { aiKeys, stripe, webhook };
}

export const PLATFORM_AI_MISSING_CODE = 'platform_ai_missing';

export const PLATFORM_AI_MISSING_MESSAGE =
  "Devr's AI isn't configured yet. The people who run this Devr server need to finish setting it up. Your work is saved; try again once they have.";

/**
 * Cloud only: the 503 a model call answers with when the server can't run AI
 * on the platform's keys or can't bill for it. Null when everything is set.
 */
export function platformAiMissingError(env: Record<string, unknown>): ApiError | null {
  if (cloudReadiness(env).ready) {
    return null;
  }

  return new ApiError(PLATFORM_AI_MISSING_MESSAGE, {
    status: 503,
    code: PLATFORM_AI_MISSING_CODE,
    isRetryable: false,
  });
}

let warned = false;

/**
 * Logs one warning per server process when Cloud is on but misconfigured,
 * naming what is missing. Called on the first request (a Worker only sees its
 * environment then). Community: never logs.
 */
export function warnIfCloudMisconfigured(env: Record<string, unknown>): void {
  if (warned) {
    return;
  }

  warned = true;

  if (editionName(env) !== 'cloud') {
    return;
  }

  const { ready, missing } = cloudReadiness(env);

  if (!ready) {
    logger.warn(
      `DEVR_EDITION is cloud, but this server is missing: ${missing.join('; ')}. ` +
        'Chat and other AI calls answer "Devr\'s AI isn\'t configured yet" until these are set.',
    );
  }
}

/** Test hook: let the next call warn again. */
export function resetCloudWarning() {
  warned = false;
}
