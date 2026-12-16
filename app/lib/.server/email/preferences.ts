import { constantTimeEqual } from '~/lib/.server/team/password';
import type { Sql } from '~/lib/.server/team/sql';

/*
 * Which email a person wants. Essential mail (sign-in, security, invites,
 * a failed payment, running out of credits) always goes out; the optional
 * kinds can be turned off in Settings → Account or with the one-click
 * unsubscribe link at the bottom of each optional email.
 *
 * Unsubscribe links carry the person's id and the kind of mail, signed with
 * HMAC-SHA256 under a random key kept in the database, so a link cannot be
 * forged for someone else and never contains an email address.
 */

export type EmailCategory = 'essential' | 'billing' | 'product';
export type OptionalCategory = Exclude<EmailCategory, 'essential'>;

export const OPTIONAL_CATEGORIES: readonly OptionalCategory[] = ['billing', 'product'];

export const CATEGORY_LABELS: Record<OptionalCategory, string> = {
  billing: 'Billing alerts',
  product: 'Product updates',
};

export interface EmailPreferences {
  billing: boolean;
  product: boolean;
}

export const DEFAULT_PREFERENCES: EmailPreferences = Object.freeze({ billing: true, product: true });

export function isOptionalCategory(value: unknown): value is OptionalCategory {
  return value === 'billing' || value === 'product';
}

export async function getPreferences(sql: Sql, userId: string): Promise<EmailPreferences> {
  const [row] = await sql<{ billing_alerts: boolean; product_updates: boolean }[]>`
    select billing_alerts, product_updates from email_preferences where user_id = ${userId}`;

  return row ? { billing: row.billing_alerts, product: row.product_updates } : { ...DEFAULT_PREFERENCES };
}

export async function savePreferences(
  sql: Sql,
  userId: string,
  patch: Partial<EmailPreferences>,
): Promise<EmailPreferences> {
  const next = { ...(await getPreferences(sql, userId)) };

  for (const category of OPTIONAL_CATEGORIES) {
    if (typeof patch[category] === 'boolean') {
      next[category] = patch[category] as boolean;
    }
  }

  await sql`
    insert into email_preferences (org_id, user_id, billing_alerts, product_updates, updated_at)
    select org_id, id, ${next.billing}, ${next.product}, now() from team_users where id = ${userId}
    on conflict (user_id) do update
      set billing_alerts = excluded.billing_alerts, product_updates = excluded.product_updates, updated_at = now()`;

  return next;
}

/** Whether this person gets mail of this kind (essential mail always). */
export async function wantsEmail(sql: Sql, userId: string | null | undefined, category: EmailCategory) {
  if (category === 'essential' || !userId) {
    return true;
  }

  return (await getPreferences(sql, userId))[category];
}

/* ---------- signed unsubscribe links ---------- */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function base64Url(bytes: Uint8Array): string {
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array {
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

async function signingKey(sql: Sql): Promise<CryptoKey> {
  const [row] = await sql<{ signing_key: string }[]>`select signing_key from email_settings where id = 1`;

  if (!row) {
    throw new Error('Email signing key missing');
  }

  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`devr/unsubscribe/${row.signing_key}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

async function signature(sql: Sql, payload: string): Promise<Uint8Array> {
  const mac = await crypto.subtle.sign('HMAC', await signingKey(sql), new TextEncoder().encode(payload));
  return new Uint8Array(mac);
}

/** A token for one person and one optional kind of mail: "<user id>.<category>.<signature>". */
export async function unsubscribeToken(sql: Sql, userId: string, category: OptionalCategory): Promise<string> {
  const payload = `${userId}.${category}`;
  return `${payload}.${base64Url(await signature(sql, payload))}`;
}

export async function verifyUnsubscribeToken(
  sql: Sql,
  token: unknown,
): Promise<{ userId: string; category: OptionalCategory } | null> {
  if (typeof token !== 'string' || token.length > 200) {
    return null;
  }

  const [userId, category, mac] = token.split('.');

  if (!userId || !UUID.test(userId) || !isOptionalCategory(category) || !mac) {
    return null;
  }

  const expected = await signature(sql, `${userId}.${category}`);

  return constantTimeEqual(fromBase64Url(mac), expected) ? { userId, category } : null;
}

/** Turns one kind of optional mail off for the token's person; false when the token is not valid. */
export async function unsubscribeWithToken(sql: Sql, token: unknown): Promise<{ category: OptionalCategory } | null> {
  const verified = await verifyUnsubscribeToken(sql, token);

  if (!verified) {
    return null;
  }

  const [exists] = await sql`select 1 from team_users where id = ${verified.userId}`;

  if (!exists) {
    return null;
  }

  await savePreferences(sql, verified.userId, { [verified.category]: false });

  return { category: verified.category };
}
