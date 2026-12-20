import type { TeamUser } from './auth';
import { LIBRARY_SEEDS } from './library-seeds';
import { audit, type RequestMeta } from './security';
import type { Sql } from './sql';
import { getProjectAccess } from './store';
import {
  libraryInputSchema,
  MAX_PROJECT_SKILLS,
  renderDesignSystemPrompt,
  renderSkillsPrompt,
  selectionSchema,
  type DesignTokens,
  type LibraryItem,
  type LibrarySelection,
} from '~/lib/team/library';
import { isAdminRole } from '~/lib/team/roles';
import type { SkillCandidate } from '~/lib/team/skill-catalogue';

/*
 * Team library storage and access rules.
 *   - Everyone sees team items and their own private items.
 *   - Creators edit their items; admins edit everything (including built-ins).
 *   - Deletion archives, so built-ins are not re-seeded after removal.
 */

export class LibraryError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

interface Row {
  id: string;
  kind: 'design' | 'skill';
  name: string;
  description: string;
  icon: string;
  instructions: string;
  tags: string[];
  tokens: DesignTokens | null;
  visibility: 'team' | 'private';
  is_default: boolean;
  seed_key: string | null;
  created_by: string | null;
  creator_name: string | null;
  updated_at: string;
}

const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function canEdit(user: TeamUser, row: Pick<Row, 'created_by' | 'seed_key'>) {
  return isAdminRole(user.role) || (row.seed_key === null && row.created_by === user.id);
}

function toItem(user: TeamUser, row: Row): LibraryItem {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description,
    icon: row.icon,
    instructions: row.instructions,
    tags: row.tags ?? [],
    tokens: row.tokens,
    visibility: row.visibility,
    isDefault: row.is_default,
    builtIn: row.seed_key !== null,
    createdBy: row.creator_name,
    createdById: row.created_by,
    updatedAt: row.updated_at,
    canEdit: canEdit(user, row),
  };
}

/**
 * The built-in design systems and skills, for one organization (a new one) or,
 * without orgId, for every organization (at startup, so new built-ins reach everyone).
 */
export async function seedLibrary(sql: Sql, orgId?: string) {
  const org = orgId ?? null;

  for (const seed of LIBRARY_SEEDS) {
    await sql`
      insert into team_library (org_id, kind, name, description, icon, instructions, tags, tokens, is_default, seed_key)
      select o.id, ${seed.kind}, ${seed.name}, ${seed.description}, ${seed.icon}, ${seed.instructions},
        ${seed.tags}, ${seed.tokens ? sql.json(seed.tokens as never) : null},
        ${Boolean(seed.isDefault) && seed.kind === 'design'}, ${seed.seedKey}
      from organizations o where (${org}::text is null or o.id = ${org})
      on conflict (org_id, seed_key) do nothing`;

    // Upgrade a built-in nobody edited: its text is still exactly an earlier version.
    if (seed.replaces?.length) {
      await sql`
        update team_library set instructions = ${seed.instructions}, description = ${seed.description}
        where seed_key = ${seed.seedKey} and instructions in ${sql(seed.replaces)}
          and (${org}::text is null or org_id = ${org})`;
    }
  }

  // Exactly one default design system per organization, unless an admin archived it.
  await sql`
    update team_library l set is_default = true
    where l.seed_key = 'design.calm-product' and l.archived_at is null
      and (${org}::text is null or l.org_id = ${org})
      and not exists (
        select 1 from team_library d
        where d.org_id = l.org_id and d.kind = 'design' and d.is_default and d.archived_at is null
      )`;
}

const SELECT = (sql: Sql, user: TeamUser) => sql`
  select l.id, l.kind, l.name, l.description, l.icon, l.instructions, l.tags, l.tokens, l.visibility,
    l.is_default, l.seed_key, l.created_by, u.name as creator_name, l.updated_at
  from team_library l left join team_users u on u.id = l.created_by
  where l.archived_at is null and (l.visibility = 'team' or l.created_by = ${user.id})`;

/**
 * Every item this user can see. With summary, a skill's instructions are cut to a
 * short preview (size holds the full length), so thousands of skills stay light;
 * open one with getItem for the full text.
 */
export async function listLibrary(
  sql: Sql,
  user: TeamUser,
  options: { summary?: boolean } = {},
): Promise<LibraryItem[]> {
  const rows = await sql<Row[]>`
    ${SELECT(sql, user)}
    order by l.kind, l.is_default desc, (l.seed_key is null) desc,
      case when l.seed_key is null then l.updated_at end desc, l.created_at, l.name`;

  return rows.map((row) => {
    const item = toItem(user, row);

    if (options.summary && row.kind === 'skill') {
      return { ...item, instructions: row.instructions.slice(0, 280), size: row.instructions.length };
    }

    return item;
  });
}

export async function getItem(sql: Sql, user: TeamUser, id: unknown): Promise<LibraryItem> {
  return toItem(user, await getRow(sql, user, id));
}

/* ---------- bring your own skills ---------- */

export const MAX_IMPORT_BATCH = 200;

export interface ImportResult {
  created: number;
  updated: number;
  skipped: { name: string; reason: string }[];
}

/**
 * Adds skills in bulk (from SKILL.md files, a ZIP or GitHub). A skill whose name
 * matches one the user can edit replaces it when replace is set, else is skipped.
 */
export async function importSkills(
  sql: Sql,
  user: TeamUser,
  input: { items?: unknown; visibility?: unknown; replace?: unknown },
  meta?: RequestMeta,
): Promise<ImportResult> {
  const items = Array.isArray(input.items) ? input.items : [];

  if (items.length === 0) {
    throw new LibraryError('Nothing to import.');
  }

  if (items.length > MAX_IMPORT_BATCH) {
    throw new LibraryError(`Send at most ${MAX_IMPORT_BATCH} skills at a time.`);
  }

  const visibility = input.visibility === 'private' ? 'private' : 'team';
  const result: ImportResult = { created: 0, updated: 0, skipped: [] };
  const seen = new Set<string>();

  for (const raw of items) {
    const candidate = (raw ?? {}) as Record<string, unknown>;

    const parsed = libraryInputSchema.safeParse({
      kind: 'skill',
      name: candidate.name,
      description: typeof candidate.description === 'string' ? candidate.description.slice(0, 240) : '',
      instructions: candidate.instructions,
      tags: Array.isArray(candidate.tags) ? candidate.tags.slice(0, 8) : [],
      icon: '',
      visibility,
    });

    const name = typeof candidate.name === 'string' ? candidate.name : 'Untitled';

    if (!parsed.success) {
      result.skipped.push({ name, reason: parsed.error.issues[0]?.message ?? 'Invalid skill' });
      continue;
    }

    const data = parsed.data;
    const key = data.name.toLowerCase();

    if (seen.has(key)) {
      result.skipped.push({ name: data.name, reason: 'Appears twice in this import' });
      continue;
    }

    seen.add(key);

    const [existing] = await sql<Pick<Row, 'id' | 'created_by' | 'seed_key'>[]>`
      select l.id, l.created_by, l.seed_key from team_library l
      where l.archived_at is null and l.kind = 'skill' and lower(l.name) = ${key}
        and (l.visibility = 'team' or l.created_by = ${user.id})
      order by (l.created_by = ${user.id}) desc limit 1`;

    if (existing) {
      if (input.replace !== true || !canEdit(user, existing)) {
        result.skipped.push({
          name: data.name,
          reason: canEdit(user, existing) ? 'Already in the library' : 'A skill with this name already exists',
        });
        continue;
      }

      await sql`
        update team_library set description = ${data.description}, instructions = ${data.instructions},
          tags = ${data.tags}, updated_by = ${user.id}, updated_at = now()
        where id = ${existing.id}`;
      result.updated++;
      continue;
    }

    await sql`
      insert into team_library (kind, name, description, icon, instructions, tags, tokens, visibility, created_by, updated_by)
      values ('skill', ${data.name}, ${data.description}, '', ${data.instructions}, ${data.tags}, null,
        ${visibility}, ${user.id}, ${user.id})`;
    result.created++;
  }

  if (result.created || result.updated) {
    await audit(sql, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'library.create',
      target: `skills: imported ${result.created}, updated ${result.updated}`,
      ip: meta?.ip,
    });
  }

  return result;
}

/** All skills this user can see, in full, for "Export all". */
export async function exportSkills(sql: Sql, user: TeamUser) {
  const rows = await sql<Row[]>`${SELECT(sql, user)} and l.kind = 'skill' order by l.name`;
  return rows.map((row) => ({
    name: row.name,
    description: row.description,
    tags: row.tags ?? [],
    instructions: row.instructions,
  }));
}

async function getRow(sql: Sql, user: TeamUser, id: unknown): Promise<Row> {
  if (!isUuid(id)) {
    throw new LibraryError('Unknown item.', 404);
  }

  const [row] = await sql<Row[]>`${SELECT(sql, user)} and l.id = ${id}`;

  if (!row) {
    throw new LibraryError('Unknown item.', 404);
  }

  return row;
}

function parseInput(input: unknown) {
  const parsed = libraryInputSchema.safeParse(input);

  if (!parsed.success) {
    throw new LibraryError(parsed.error.issues[0]?.message ?? 'Invalid item.');
  }

  return parsed.data;
}

export async function createItem(sql: Sql, user: TeamUser, input: unknown, meta?: RequestMeta) {
  const data = parseInput(input);

  const [row] = await sql<{ id: string }[]>`
    insert into team_library (kind, name, description, icon, instructions, tags, tokens, visibility, created_by, updated_by)
    values (${data.kind}, ${data.name}, ${data.description}, ${data.icon}, ${data.instructions}, ${data.tags},
      ${data.kind === 'design' && data.tokens ? sql.json(data.tokens as never) : null}, ${data.visibility},
      ${user.id}, ${user.id})
    returning id`;

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'library.create',
    target: `${data.kind}: ${data.name}`,
    ip: meta?.ip,
  });

  return toItem(user, await getRow(sql, user, row.id));
}

export async function updateItem(sql: Sql, user: TeamUser, id: unknown, input: unknown, meta?: RequestMeta) {
  const existing = await getRow(sql, user, id);

  if (!canEdit(user, existing)) {
    throw new LibraryError(
      existing.seed_key
        ? 'Built-in items can only be changed by an admin. Duplicate it to make your own.'
        : 'Only the creator or an admin can change this.',
      403,
    );
  }

  const data = parseInput({ ...(input as object), kind: existing.kind });

  await sql`
    update team_library set name = ${data.name}, description = ${data.description}, icon = ${data.icon},
      instructions = ${data.instructions}, tags = ${data.tags},
      tokens = ${data.kind === 'design' && data.tokens ? sql.json(data.tokens as never) : null},
      visibility = ${existing.is_default ? 'team' : data.visibility}, updated_by = ${user.id}, updated_at = now()
    where id = ${existing.id}`;

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'library.update',
    target: `${existing.kind}: ${data.name}`,
    ip: meta?.ip,
  });

  return toItem(user, await getRow(sql, user, existing.id));
}

export async function duplicateItem(sql: Sql, user: TeamUser, id: unknown, meta?: RequestMeta) {
  const source = await getRow(sql, user, id);

  return createItem(
    sql,
    user,
    {
      kind: source.kind,
      name: `${source.name} copy`.slice(0, 60),
      description: source.description,
      icon: source.icon,
      instructions: source.instructions,
      tags: source.tags,
      tokens: source.tokens,
      visibility: 'team',
    },
    meta,
  );
}

export async function archiveItem(sql: Sql, user: TeamUser, id: unknown, meta?: RequestMeta) {
  const existing = await getRow(sql, user, id);

  if (!canEdit(user, existing)) {
    throw new LibraryError('Only the creator or an admin can delete this.', 403);
  }

  if (existing.is_default) {
    throw new LibraryError('Mark another design system as recommended first.');
  }

  await sql`update team_library set archived_at = now(), updated_by = ${user.id} where id = ${existing.id}`;
  await sql`delete from team_project_library where item_id = ${existing.id}`;
  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'library.delete',
    target: `${existing.kind}: ${existing.name}`,
    ip: meta?.ip,
  });
}

export async function setDefaultDesign(sql: Sql, user: TeamUser, id: unknown, meta?: RequestMeta) {
  if (!isAdminRole(user.role)) {
    throw new LibraryError('Only admins can change the recommended design system.', 403);
  }

  const existing = await getRow(sql, user, id);

  if (existing.kind !== 'design' || existing.visibility !== 'team') {
    throw new LibraryError('The default must be a team design system.');
  }

  await sql.begin(async (tx) => {
    await tx`update team_library set is_default = false where kind = 'design' and is_default`;
    await tx`update team_library set is_default = true where id = ${existing.id}`;
  });

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'library.default',
    target: existing.name,
    ip: meta?.ip,
  });
}

/* ---------- per-project selection ---------- */

async function projectId(sql: Sql, key: unknown): Promise<string | null> {
  if (typeof key !== 'string' || !key || key.length > 200) {
    return null;
  }

  const [row] = await sql<{ id: string }[]>`
    select id from team_projects where id = ${key} or url_id = ${key} order by (id = ${key}) desc limit 1`;

  return row?.id ?? null;
}

/** designId null = no design system (the user describes the look). */
export async function getSelection(sql: Sql, user: TeamUser, projectKey: unknown): Promise<LibrarySelection> {
  const id = await projectId(sql, projectKey);

  if (!id) {
    return { designId: null, skillIds: [] };
  }

  const rows = await sql<{ id: string; kind: 'design' | 'skill' }[]>`
    select l.id, l.kind from team_project_library p join team_library l on l.id = p.item_id
    where p.project_id = ${id} and l.archived_at is null and (l.visibility = 'team' or l.created_by = ${user.id})`;

  return {
    designId: rows.find((row) => row.kind === 'design')?.id ?? null,
    skillIds: rows.filter((row) => row.kind === 'skill').map((row) => row.id),
  };
}

export async function setSelection(sql: Sql, user: TeamUser, projectKey: unknown, selection: unknown) {
  const id = await projectId(sql, projectKey);

  if (!id) {
    throw new LibraryError('Save the project first (send one message).', 404);
  }

  if (!['owner', 'edit'].includes(await getProjectAccess(sql, user, id))) {
    throw new LibraryError('You can view this project but not change it.', 403);
  }

  const parsed = selectionSchema.safeParse(selection);

  if (!parsed.success) {
    throw new LibraryError('Invalid selection.');
  }

  const ids = [...new Set([...(parsed.data.designId ? [parsed.data.designId] : []), ...(parsed.data.skillIds ?? [])])];

  const visible = ids.length
    ? await sql<{ id: string; kind: string }[]>`
        select id, kind from team_library where id in ${sql(ids)} and archived_at is null
          and (visibility = 'team' or created_by = ${user.id})`
    : [];

  if (visible.filter((row) => row.kind === 'design').length > 1) {
    throw new LibraryError('Pick one design system per project.');
  }

  await sql.begin(async (tx) => {
    await tx`delete from team_project_library where project_id = ${id}`;

    for (const row of visible) {
      await tx`insert into team_project_library (project_id, item_id) values (${id}, ${row.id}) on conflict do nothing`;
    }
  });

  return getSelection(sql, user, id);
}

/* ---------- prompt ---------- */

const NO_DESIGN_SYSTEM = `<design_direction>
No design system is selected. Follow any style, colours, fonts, mood or reference the person describes (in this message or earlier ones) exactly. When they have not described a look, use the calm default look, tuned to fit the app and its users, and keep it consistent across every screen.
</design_direction>`;

/** At most this many skills are listed for the AI (name, description and tags only). */
export const SKILL_LIST_LIMIT = 2000;

/**
 * Every skill this person may use (team skills and their own private ones),
 * without instructions: the AI chooses from names and descriptions, and loads
 * a skill's full text only when it uses it. Imported skill packs are ordinary
 * skills here. Newest team-made skills first, built-ins last.
 */
export async function listSkillCandidates(sql: Sql, user: TeamUser): Promise<SkillCandidate[]> {
  const rows = await sql<{ id: string; name: string; description: string; tags: string[] | null }[]>`
    select l.id, l.name, l.description, l.tags
    from team_library l
    where l.archived_at is null and l.kind = 'skill' and (l.visibility = 'team' or l.created_by = ${user.id})
    order by (l.seed_key is null) desc, l.updated_at desc, l.name
    limit ${SKILL_LIST_LIMIT}`;

  return rows.map((row) => ({ id: row.id, name: row.name, description: row.description, tags: row.tags ?? [] }));
}

/** One skill's full instructions, or null when it does not exist or this person may not use it. */
export async function getSkillInstructions(
  sql: Sql,
  user: TeamUser,
  id: string,
): Promise<{ id: string; name: string; instructions: string } | null> {
  if (!isUuid(id)) {
    return null;
  }

  const [row] = await sql<Row[]>`${SELECT(sql, user)} and l.kind = 'skill' and l.id = ${id}`;

  return row ? { id: row.id, name: row.name, instructions: row.instructions } : null;
}

/** The ids of the skills the user attached by hand (lenient: malformed ids are dropped). */
export function selectedSkillIds(selection: unknown) {
  const raw = (selection ?? {}) as { skillIds?: unknown };
  return Array.isArray(raw.skillIds) ? raw.skillIds.filter(isUuid).slice(0, MAX_PROJECT_SKILLS + 10) : [];
}

/**
 * Builds the system-prompt section for a chat request from ids the client sent.
 * Items are loaded from the database and filtered by visibility; unknown ids are
 * ignored. With no design id there is no design system: the look follows the user's own description.
 */
export async function buildLibraryPrompt(
  sql: Sql,
  user: TeamUser,
  selection: unknown,
  autoSkillIds: string[] = [],
): Promise<string> {
  // Lenient: malformed ids are dropped, the rest still apply.
  const raw = (selection ?? {}) as { designId?: unknown; skillIds?: unknown };
  const designId = isUuid(raw.designId) ? raw.designId : null;

  const skillIds = [...new Set([...selectedSkillIds(selection), ...autoSkillIds.filter(isUuid)])].slice(
    0,
    MAX_PROJECT_SKILLS + 4,
  );

  const ids = [...new Set([...(designId ? [designId] : []), ...skillIds])];

  if (ids.length === 0) {
    return NO_DESIGN_SYSTEM;
  }

  const rows = await sql<Row[]>`
    ${SELECT(sql, user)}
    and l.id in ${sql(ids)}`;

  // No design system unless one was picked: then the design follows what the user describes.
  const design = rows.find((row) => row.kind === 'design' && row.id === designId);
  const skills = rows.filter((row) => row.kind === 'skill' && skillIds.includes(row.id));

  return [design ? renderDesignSystemPrompt(design) : NO_DESIGN_SYSTEM, renderSkillsPrompt(skills)]
    .filter(Boolean)
    .join('\n\n');
}
