import type { TeamUser } from './auth';
import { audit, type RequestMeta } from './security';
import { normalizeEmail, withSql, type Sql, type TeamEnv } from './sql';

/*
 * Organizations (docs/organizations.md). Each person belongs to exactly one; all
 * of an organization's data carries its id and is fenced off by row-level
 * security. Community has one organization ('default'); Devr Cloud creates a
 * new one for every signup.
 */

export interface Organization {
  id: string;
  slug: string;
  name: string;
  ownerId: string | null;
}

export const MAX_ORG_NAME_LENGTH = 80;

/** "Sara's team" from "Sara Ahmed"; the email's name when there is no name. */
export function defaultOrgName(name: string, email = ''): string {
  const first = name.trim().split(/\s+/)[0] || email.split('@')[0] || '';
  const clean = first.replace(/[^\p{L}\p{N}._-]/gu, '').slice(0, 40);

  return clean ? `${clean}'s team` : 'My team';
}

export function cleanOrgName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const name = value.replace(/\s+/g, ' ').trim();

  return name.length >= 1 && name.length <= MAX_ORG_NAME_LENGTH ? name : null;
}

/** A url-safe, unique-looking slug; uniqueness itself is the database's job. */
export function orgSlug(name: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/'s team$/, '')
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) || 'team';

  const suffix = crypto.getRandomValues(new Uint32Array(1))[0].toString(36).padStart(6, '0').slice(0, 6);

  return `${base}-${suffix}`;
}

export interface NewOrganizationOwner {
  email: string;
  name: string;
  passwordHash: string;

  /** Signed up with an email address that is not confirmed yet. */
  unverified?: boolean;
}

/**
 * A new organization with its owner, on the system path (the caller runs it
 * inside withSystem). Returns null when the email already has an account.
 */
export async function createOrganization(
  sql: Sql,
  owner: NewOrganizationOwner,
  name?: string,
): Promise<{ org: Organization; user: TeamUser } | null> {
  const email = normalizeEmail(owner.email);
  const orgName = cleanOrgName(name) ?? defaultOrgName(owner.name, email);

  return sql.begin(async (tx) => {
    const [taken] = await tx`select 1 from team_users where email = ${email}`;

    if (taken) {
      return null;
    }

    const [org] = await tx<{ id: string; slug: string; name: string }[]>`
      insert into organizations (slug, name) values (${orgSlug(orgName)}, ${orgName})
      returning id, slug, name`;

    const [user] = await tx<{ id: string }[]>`
      insert into team_users (org_id, email, name, password_hash, role, email_unverified)
      values (${org.id}, ${email}, ${owner.name.trim().slice(0, 100) || email.split('@')[0]},
        ${owner.passwordHash}, 'owner', ${owner.unverified === true})
      on conflict (email) do nothing
      returning id`;

    if (!user) {
      throw new Error('That email already has an account.');
    }

    await tx`update organizations set owner_id = ${user.id} where id = ${org.id}`;

    const { seedLibrary } = await import('./library');
    await seedLibrary(tx as unknown as Sql, org.id);

    return {
      org: { id: org.id, slug: org.slug, name: org.name, ownerId: user.id },
      user: { id: user.id, email, name: owner.name, role: 'owner' as const, orgId: org.id },
    };
  });
}

/** The current organization (the request's scope). */
export async function currentOrganization(env: TeamEnv): Promise<Organization | null> {
  const [row] = await withSql(
    env,
    (sql) => sql<{ id: string; slug: string; name: string; owner_id: string | null }[]>`
      select id, slug, name, owner_id from organizations where id = current_setting('devr.org_id', true)`,
  );

  return row ? { id: row.id, slug: row.slug, name: row.name, ownerId: row.owner_id } : null;
}

/** Settings → Team: the owner renames the organization. Returns an error message or null. */
export async function renameOrganization(
  env: TeamEnv,
  user: TeamUser,
  value: unknown,
  meta?: RequestMeta,
): Promise<string | null> {
  if (user.role !== 'owner') {
    return 'Only the owner can rename the team.';
  }

  const name = cleanOrgName(value);

  if (!name) {
    return `Use 1 to ${MAX_ORG_NAME_LENGTH} characters.`;
  }

  await withSql(env, async (sql) => {
    // Row-level security already limits this to the person's organization; the filter says so too.
    await sql`update organizations set name = ${name} where id = current_setting('devr.org_id', true)`;
    await audit(sql, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'team.rename',
      target: name,
      ip: meta?.ip,
    });
  });

  return null;
}
