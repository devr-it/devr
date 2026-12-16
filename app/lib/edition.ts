/*
 * Two editions from one codebase, chosen by DEVR_EDITION (default: community).
 *
 * - community: everything works as it always has. People bring their own AI
 *   keys or the organization's; there is no billing, no credit check, and
 *   nothing ever talks to Stripe.
 * - cloud: Devr Cloud. The organization pays for a plan and credit packs, AI
 *   runs on the platform's keys, and every model call is charged to the
 *   organization's credit balance.
 *
 * Code outside app/cloud/ only sees this interface. The Cloud implementation is
 * loaded on demand by app/lib/.server/edition.ts and only when DEVR_EDITION is
 * cloud, so the Community tree (without app/cloud/) builds and runs unchanged.
 * Pure and safe for browser code: it only reads a value.
 */

export type EditionName = 'cloud' | 'community';

/** The edition a server runs as. Anything other than "cloud" is Community. */
export function editionName(env: unknown): EditionName {
  const value = (env as Record<string, unknown> | null | undefined)?.DEVR_EDITION;

  return typeof value === 'string' && value.trim().toLowerCase() === 'cloud' ? 'cloud' : 'community';
}

/** Who may buy credits decides what an out-of-credits message offers. */
export type CreditRefusalCode = 'credits_buy' | 'credits_ask_owner';

/** A model call the organization's plan or balance does not allow (answered with a 402). */
export interface CreditRefusal {
  allowed: false;
  code: CreditRefusalCode;
  message: string;
}

/** A model call that may go ahead, with what is left to spend. */
export interface CreditAllowance {
  allowed: true;

  /** Micro-credits left in the organization's balance; null when nothing is metered (Community). */
  remainingMicro: number | null;
}

export type CreditCheck = CreditRefusal | CreditAllowance;

/** The person a check or charge is for. */
export interface EditionUser {
  id: string;
  role: string;

  /** The person's organization (billing is per organization). */
  orgId?: string;
  email?: string;
  name?: string;
}

/** One metered model call, priced at the provider's cost. */
export interface MeteredCall {
  userId: string | null;
  costUsd: number;
  task: string;

  /** Billed to the person's own key: never charged in credits. */
  ownKey?: boolean;
}

export type BillingRoute = 'summary' | 'checkout' | 'portal' | 'webhook';

/**
 * Devr Cloud signup (docs/sign-in.md): 'page' (what /signup shows), 'email'
 * (the email form), 'verify' (a verification link) and 'resend' (another link).
 */
export type SignupAction = 'page' | 'email' | 'verify' | 'resend';

export interface BillingRequest {
  request: Request;
  env: Record<string, unknown>;
  user: EditionUser | null;

  /** Lets work (sending email) continue after the response; Cloudflare's ctx.waitUntil. */
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface Edition {
  readonly name: EditionName;

  /** Personal and browser AI keys are ignored: every call runs on the platform's keys. */
  readonly platformKeysOnly: boolean;

  /** Before a model call: may this person's organization spend now? */
  checkCredits(env: Record<string, unknown>, user: EditionUser | undefined): Promise<CreditCheck>;

  /** After calls were metered and saved: charge them to the organization's balance. */
  chargeUsage(env: Record<string, unknown>, calls: MeteredCall[]): Promise<void>;

  /** Micro-credits for a dollar amount of provider cost (0 when nothing is charged). */
  creditsFor(env: Record<string, unknown>, costUsd: number): number;

  /** The billing API routes; Community answers 404. */
  handleBilling(route: BillingRoute, request: BillingRequest): Promise<Response>;

  /**
   * Devr Cloud's platform pages and their API (`action` names the call). Community, and
   * anyone the Cloud edition does not let in, gets a plain 404.
   */
  handlePlatform(action: string, request: BillingRequest): Promise<Response>;

  /** Anyone may create an account and a new organization (/signup, "Continue with" from there). */
  readonly openSignup: boolean;

  /** Signup and email verification; Community answers 404. */
  handleSignup(action: SignupAction, request: BillingRequest): Promise<Response>;
}

const notFound = () => Response.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });

/** Community: every check passes, nothing is charged, there are no billing routes. */
export const COMMUNITY_EDITION: Edition = Object.freeze({
  name: 'community' as const,
  platformKeysOnly: false,
  checkCredits: async () => ({ allowed: true as const, remainingMicro: null }),
  chargeUsage: async () => undefined,
  creditsFor: () => 0,
  handleBilling: async () => notFound(),
  handlePlatform: async () => notFound(),
  openSignup: false,
  handleSignup: async () => notFound(),
});
