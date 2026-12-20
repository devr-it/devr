import { cloudExtension } from '@devr/cloud/extension';
import { constantTimeEqual } from '~/lib/.server/team/password';
import type { Sql } from '~/lib/.server/team/sql';
import type { ExtraEmailCategory } from '~/lib/cloud-extension';

/*
 * Which email a person wants. Essential mail (sign-in, security, invites and
 * whatever the Cloud code marks essential) always goes out; the optional kinds
 * can be turned off in Settings → Account or with the one-click unsubscribe
 * link at the bottom of each optional email. The Cloud code adds its own
 * optional kinds, each with its own column in email_preferences.
 *
 * Unsubscribe links carry the person's id and the kind of mail, signed with
 * HMAC-SHA256 under a random key kept in the database, so a link cannot be
 * forged for someone else and never contains an email address.
 */

export type OptionalCategory = 'product' | (typeof cloudExtension.emailCategories)[number]['id'];
export type EmailCategory = 'essential' | OptionalCategory;

/** Every optional kind of mail: the Cloud code's first, then product updates. */
export const EMAIL_CATEGORIES: readonly (ExtraEmailCategory & { id: OptionalCategory })[] = [
  ...cloudExtension.emailCategories,
  {
    id: 'product',
    column: 'product_updates',
    label: 'Product updates',
    description: 'Occasional news about what’s new in Devr.',
  },
];

export const OPTIONAL_CATEGORIES: readonly OptionalCategory[] = EMAIL_CATEGORIES.map((category) => category.id);

export const CATEGORY_LABELS = Object.fromEntries(
  EMAIL_CATEGORIES.map((category) => [category.id, category.label]),
) as Record<OptionalCategory, string>;

export type EmailPreferences = Record<OptionalCategory, boolean>;

export const DEFAULT_PREFERENCES: EmailPreferences = Object.freeze(
  Object.fromEntries(OPTIONAL_CATEGORIES.map((id) => [id, true])) as EmailPreferences,
);

/** The email_preferences column for each optional kind; checked so a column name never carries SQL. */
export const PREFERENCE_COLUMNS: readonly string[] = EMAIL_CATEGORIES.map(({ column }) => {
  if (!/^[a-z][a-z0-9_]*$/.test(column)) {
    throw new Error(`Bad email preference column: ${column}`);
  }

  return column;
});

export function isOptionalCategory(value: unknown): value is OptionalCategory {
  return typeof value === 'string' && (OPTIONAL_CATEGORIES as readonly string[]).includes(value);
}

export async function getPreferences(sql: Sql, userId: string): Promise<EmailPreferences> {
  const [row] = await sql<Record<string, boolean>[]>`
    select ${sql(PREFERENCE_COLUMNS as string[])} from email_preferences where user_id = ${userId}`;

  if (!row) {
    return { ...DEFAULT_PREFERENCES };
  }

  return Object.fromEntries(EMAIL_CATEGORIES.map(({ id, column }) => [id, row[column]])) as EmailPreferences;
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

  const values = Object.fromEntries(EMAIL_CATEGORIES.map(({ id, column }) => [column, next[id]]));

  await sql`
    insert into email_preferences (org_id, user_id)
    select org_id, id from team_users where id = ${userId}
    on conflict (user_id) do nothing`;
  await sql`
    update email_preferences set ${sql(values, ...PREFERENCE_COLUMNS)}, updated_at = now()
    where user_id = ${userId}`;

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
