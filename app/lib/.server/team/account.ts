import type { TeamUser } from './auth';
import type { Sql } from './sql';
import { normalizeDisplayName, validateDisplayName, validatePhoto, type PhotoType } from '~/lib/team/account';

/*
 * A signed-in member's own name and photo. The photo is a small square
 * (~256 px) kept in team_users, so backups include it and no file store is needed.
 */

export interface StoredPhoto {
  data: Uint8Array<ArrayBuffer>;
  type: PhotoType;
  updatedAt: string;
}

export async function updateOwnName(
  sql: Sql,
  user: TeamUser,
  value: unknown,
): Promise<{ error: string } | { name: string }> {
  const error = validateDisplayName(value);

  if (error) {
    return { error };
  }

  const name = normalizeDisplayName(value);

  await sql`update team_users set name = ${name} where id = ${user.id}`;

  return { name };
}

export async function saveOwnPhoto(
  sql: Sql,
  user: TeamUser,
  photo: { type: string; bytes: Uint8Array },
): Promise<{ error: string } | { version: string }> {
  const error = validatePhoto({ type: photo.type, size: photo.bytes.byteLength, bytes: photo.bytes });

  if (error) {
    return { error };
  }

  const [row] = await sql<{ version: string }[]>`
    update team_users
    set photo = ${Buffer.from(photo.bytes)}, photo_type = ${photo.type}, photo_updated_at = now()
    where id = ${user.id}
    returning photo_updated_at::text as version`;

  return { version: row?.version ?? String(Date.now()) };
}

export async function removeOwnPhoto(sql: Sql, user: TeamUser): Promise<void> {
  await sql`update team_users set photo = null, photo_type = null, photo_updated_at = null where id = ${user.id}`;
}

export async function getPhoto(sql: Sql, userId: string): Promise<StoredPhoto | null> {
  const [row] = await sql<{ photo: Uint8Array | null; photo_type: PhotoType | null; version: string | null }[]>`
    select photo, photo_type, photo_updated_at::text as version from team_users where id = ${userId}`;

  if (!row?.photo || !row.photo_type) {
    return null;
  }

  return { data: new Uint8Array(row.photo), type: row.photo_type, updatedAt: row.version ?? '' };
}
