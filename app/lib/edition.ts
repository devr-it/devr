/*
 * Two editions from one codebase, chosen by DEVR_EDITION (default: community).
 *
 * - community: everything works as it always has. People bring their own AI
 *   keys or the organization's, and every model call the spending limits
 *   allow goes ahead.
 * - cloud: Devr Cloud, the hosted service. Its code lives in app/cloud/,
 *   which the public Community tree does not have.
 *
 * Code outside app/cloud/ only sees this interface. The Cloud implementation is
 * loaded on demand by app/lib/.server/edition.ts and only when DEVR_EDITION is
 * cloud, so the Community tree (without app/cloud/) builds and runs unchanged.
 * Pure and safe for browser code: it only reads a value.
 */

import { CLOUD_CODE_PRESENT } from '@devr/cloud/present';
import { formatUsd } from '~/lib/team/model-prices';

export type EditionName = 'cloud' | 'community';

/**
 * The edition a server runs as. Anything other than "cloud" is Community, and so is
 * a build without the Devr Cloud code (the public tree): a stray DEVR_EDITION=cloud
 * there must not switch on Cloud-only paths that have nothing behind them.
 */
export function editionName(env: unknown): EditionName {
  if (!CLOUD_CODE_PRESENT) {
    return 'community';
  }

  const value = (env as Record<string, unknown> | null | undefined)?.DEVR_EDITION;

  return typeof value === 'string' && value.trim().toLowerCase() === 'cloud' ? 'cloud' : 'community';
}

/**
 * What the chat shows for a refusal the edition explains itself: a title, one
 * plain sentence, an icon and, when there is one, a next step as a button.
 */
export interface RefusalNotice {
  title: string;
  summary: string;
  icon?: string;
  action?: { label: string; href: string };
}

/** A model call the edition does not allow now (answered with a 402). */
export interface AllowanceRefusal {
  allowed: false;
  code: string;
  message: string;
  notice?: RefusalNotice;
}

/** A model call that may go ahead. */
export interface AllowanceGranted {
  allowed: true;

  /** What is left to spend, in the edition's own units; null when nothing is metered (Community). */
  remaining: number | null;
}

export type AllowanceCheck = AllowanceRefusal | AllowanceGranted;

/** The person a check or charge is for. */
export interface EditionUser {
  id: string;
  role: string;

  /** The person's organization. */
  orgId?: string;
  email?: string;
  name?: string;
}

/** One metered model call, priced at the provider's cost. */
export interface MeteredCall {
  /** Names the call: the same one handed over twice is charged once. */
  id?: string;
  userId: string | null;
  costUsd: number;
  task: string;

  /** Paid with the person's own key. */
  ownKey?: boolean;
}

/** A request an edition answers itself (its own pages and API). */
export interface EditionRequest {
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
  checkAllowance(env: Record<string, unknown>, user: EditionUser | undefined): Promise<AllowanceCheck>;

  /** After calls were metered and saved: hand them to the edition. */
  chargeUsage(env: Record<string, unknown>, calls: MeteredCall[]): Promise<void>;

  /** A dollar amount of provider cost in the units `remaining` counts (0 when nothing is metered). */
  unitsFor(env: Record<string, unknown>, costUsd: number): number;

  /** A dollar amount of provider cost the way people see spending here: dollars, or the edition's own units. */
  amountText(env: Record<string, unknown>, costUsd: number): string;

  /**
   * The edition's own pages and API: `area` names the feature, `action` the call.
   * Community, and anyone the edition does not let in, gets a plain 404.
   */
  handle(area: string, action: string, request: EditionRequest): Promise<Response>;

  /** Anyone may create an account and a new organization ("Continue with" on the sign-in page). */
  readonly openSignup: boolean;

  /** The edition's extra /api/health fields (presence only, never a value); null when it has none. */
  health(env: Record<string, unknown>): object | null;

  /** Why this server cannot run model calls yet (a 503 with this code and message), or null. */
  unavailable(env: Record<string, unknown>): { code: string; message: string } | null;

  /** Work that is due now and then (Devr Cloud: hosting charges), started by whichever request comes along. */
  chores(env: Record<string, unknown>): Promise<void>;

  /** Logs, by name only, what the server is missing; called once per process. */
  warnIfMisconfigured(env: Record<string, unknown>): void;

  /**
   * The settings requests run on, when the edition supplies them (Devr Cloud: hosting only on the
   * platform's own accounts, keys saved in the app ignored). Null: the server's own settings, with
   * the keys saved on the setup pages filling gaps.
   */
  platformSettings(env: Record<string, unknown>): Record<string, unknown> | null;
}

const notFound = () => Response.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });

/** Community: every check passes, nothing is metered, there are no edition pages. */
export const COMMUNITY_EDITION: Edition = Object.freeze({
  name: 'community' as const,
  platformKeysOnly: false,
  checkAllowance: async () => ({ allowed: true as const, remaining: null }),
  chargeUsage: async () => undefined,
  unitsFor: () => 0,
  amountText: (_env: Record<string, unknown>, costUsd: number) => formatUsd(costUsd),
  handle: async () => notFound(),
  openSignup: false,
  health: () => null,
  unavailable: () => null,
  chores: async () => undefined,
  warnIfMisconfigured: () => undefined,
  platformSettings: () => null,
});
