import { AsyncLocalStorage } from 'node:async_hooks';

/*
 * Which organization a piece of server work belongs to (docs/organizations.md).
 *
 * Every database connection the Studio opens carries the scope it was opened in
 * (see withSql in sql.ts): the organization's id in `devr.org_id`, or the
 * audited system flag in `devr.system`. Row-level security on every tenant
 * table compares rows with those settings, so a query that forgets its
 * `where org_id = …` still sees only its own organization, and work with no
 * scope at all sees nothing (fail closed).
 *
 * A request starts with no scope. The team gate resolves the signed-in person
 * (a system lookup by session token) and the rest of the request runs in that
 * person's organization. Work that must cross organizations (sign-in before the
 * person is known, Stripe webhooks, the email outbox, the operator dashboard,
 * signup itself) asks for the system scope by name; each name is listed in
 * SYSTEM_REASONS and in docs/organizations.md, and a test keeps the two in step.
 */

export type TenantScope = { kind: 'org'; orgId: string } | { kind: 'system'; reason: SystemReason } | { kind: 'none' };

/** Every reason the system scope may be used for. Adding one means adding it to docs/organizations.md. */
export const SYSTEM_REASONS = {
  'auth.session': 'Resolve the signed-in person (and their organization) from the session cookie.',
  'auth.login': 'Sign in with email and password, throttling and the login audit (person not known yet).',
  'auth.invite': 'Read and accept a team invite (the invite names the organization).',
  'auth.reset': 'Password reset links and "Forgot password?" requests (person not signed in).',
  'auth.oauth': 'Continue with Google / GitHub: match the provider account to a person.',
  'auth.setup': 'First-run setup: is there an owner yet, create the first owner.',
  'auth.signup': 'Devr Cloud signup: create the person and their new organization, email verification.',
  'email.outbox': 'Deliver queued email for every organization; the unsubscribe signing key.',
  'email.unsubscribe': 'One-click unsubscribe links (signed, person not signed in).',
  'billing.webhook': 'Stripe webhooks: find the organization from the Stripe customer or metadata.',
  'operator.dashboard': 'Devr Cloud operators: list and manage organizations (operators only).',
  'apps.lookup': 'Find a published app (and its organization) by slug, share link or remix page.',
  'errors.log': 'Save server errors to the log of the organization the request belonged to.',
  migrations: 'Schema changes and the organization backfill at startup.',
} as const;

export type SystemReason = keyof typeof SYSTEM_REASONS;

/** The organization every row that existed before organizations belongs to (also Community's only one). */
export const DEFAULT_ORG_ID = 'default';

interface Holder {
  scope: TenantScope;
}

const storage = new AsyncLocalStorage<Holder>();

const NONE: TenantScope = Object.freeze({ kind: 'none' as const });

/** The scope of the work running now; no scope at all is `none` (sees no tenant rows). */
export function currentScope(): TenantScope {
  return storage.getStore()?.scope ?? NONE;
}

/** The organization of the work running now, or null (system or no scope). */
export function currentOrgId(): string | null {
  const scope = currentScope();

  return scope.kind === 'org' ? scope.orgId : null;
}

export function isValidOrgId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/** Run fn in one organization. An invalid id runs it with no scope (nothing visible). */
export function inOrg<T>(orgId: string | null | undefined, fn: () => T): T {
  const scope: TenantScope = isValidOrgId(orgId) ? { kind: 'org', orgId } : NONE;

  return storage.run({ scope }, fn);
}

/** Run fn with no organization: tenant tables return no rows and refuse writes. */
export function inNoOrg<T>(fn: () => T): T {
  return storage.run({ scope: NONE }, fn);
}

/** Run fn across organizations, for one of the listed reasons only. */
export function asSystem<T>(reason: SystemReason, fn: () => T): T {
  if (!(reason in SYSTEM_REASONS)) {
    throw new Error(`Unknown system reason: ${String(reason)}`);
  }

  return storage.run({ scope: { kind: 'system', reason } }, fn);
}

/** The database settings for a scope (startup parameters of the connection). */
export function scopeSettings(scope: TenantScope): { orgId: string; system: 'on' | 'off' } {
  if (scope.kind === 'org') {
    return { orgId: scope.orgId, system: 'off' };
  }

  return { orgId: '', system: scope.kind === 'system' ? 'on' : 'off' };
}
