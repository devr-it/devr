import type { TeamUser } from './auth';
import { audit } from './security';
import type { Sql } from './sql';
import { DEFAULT_ORG_ID } from './tenant';
import { canDeleteProject, isAdminRole } from '~/lib/team/roles';

/*
 * Server side of the project store. The browser's persistence layer
 * (app/lib/persistence/storage/db.ts) used to talk to IndexedDB; it now sends each
 * operation here. Records keep the exact shape the browser stored, so the client
 * code that reads and migrates them is unchanged.
 *
 * Access model: every project has a team-wide level (team_access: edit, view or
 * none) and may grant specific people editor or viewer rights. The owner and
 * admins always have full access; only they can delete or change sharing.
 * Saves carry the revision they were based on, so a stale save gets a conflict
 * (409) instead of silently overwriting a teammate's work.
 */

interface ProjectRow {
  id: string;
  url_id: string | null;
  description: string | null;
  messages: unknown[];
  timestamp: string;
  metadata: unknown;
  owner_id: string | null;
  owner_name: string | null;
  revision?: number;
  access?: ProjectAccess;
}

export type ProjectAccess = 'owner' | 'edit' | 'view' | 'none';

export interface StoredChat {
  id: string;
  urlId?: string;
  description?: string;
  messages: unknown[];
  timestamp: string;
  metadata?: unknown;
  ownerId?: string;
  ownerName?: string;
  revision?: number;
  access?: ProjectAccess;
}

export class StoreError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

function toChat(row: ProjectRow): StoredChat {
  return {
    id: row.id,
    urlId: row.url_id ?? undefined,
    description: row.description ?? undefined,
    messages: row.messages ?? [],
    timestamp: row.timestamp,
    metadata: row.metadata ?? undefined,
    ownerId: row.owner_id ?? undefined,
    ownerName: row.owner_name ?? undefined,
    revision: row.revision,
    access: row.access,
  };
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) {
    throw new StoreError(`Missing ${field}`);
  }

  return value;
}

function optStr(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new StoreError(`Invalid ${field}`);
  }

  return value;
}

function json(sql: Sql, value: unknown) {
  return sql.json((value ?? null) as Parameters<Sql['json']>[0]);
}

/** The caller's access level for project row `p` (needs the member join `m`). */
const accessExpr = (sql: Sql, user: TeamUser) => sql`
  case
    when ${isAdminRole(user.role)} or p.owner_id = ${user.id} or p.owner_id is null then 'owner'
    when m.role = 'editor' or p.team_access = 'edit' then 'edit'
    when m.role = 'viewer' or p.team_access = 'view' then 'view'
    else 'none'
  end`;

const memberJoin = (sql: Sql, user: TeamUser) => sql`
  left join team_project_members m on m.project_id = p.id and m.user_id = ${user.id}`;

const projectColumns = (sql: Sql, user: TeamUser) => sql`
  p.id, p.url_id, p.description, p.messages, p.timestamp, p.metadata, p.owner_id, u.name as owner_name,
  p.revision, ${accessExpr(sql, user)} as access`;

async function selectChat(sql: Sql, user: TeamUser, by: 'id' | 'urlId', key: string): Promise<StoredChat | null> {
  const rows = await sql<ProjectRow[]>`
    select ${projectColumns(sql, user)}
    from team_projects p left join team_users u on u.id = p.owner_id ${memberJoin(sql, user)}
    where ${by === 'id' ? sql`p.id = ${key}` : sql`p.url_id = ${key}`}`;

  return rows[0] && rows[0].access !== 'none' ? toChat(rows[0]) : null;
}

const RANK: Record<ProjectAccess, number> = { none: 0, view: 1, edit: 2, owner: 3 };

/** Access level for a project id or url id; 'none' if it does not exist. */
export async function getProjectAccess(sql: Sql, user: TeamUser, key: string): Promise<ProjectAccess> {
  const [row] = await sql<{ access: ProjectAccess }[]>`
    select ${accessExpr(sql, user)} as access
    from team_projects p ${memberJoin(sql, user)}
    where p.id = ${key} or p.url_id = ${key}
    order by (p.id = ${key}) desc limit 1`;

  return row?.access ?? 'none';
}

export async function requireProjectAccess(sql: Sql, user: TeamUser, key: string, needed: 'view' | 'edit') {
  const access = await getProjectAccess(sql, user, key);

  if (RANK[access] < RANK[needed]) {
    throw new StoreError(
      access === 'none'
        ? 'You do not have access to this project.'
        : 'You can view this project but not change it. Ask the owner for edit access.',
      403,
    );
  }

  return access;
}

async function assertCanDelete(sql: Sql, user: TeamUser, id: string) {
  const [row] = await sql<{ owner_id: string | null }[]>`select owner_id from team_projects where id = ${id}`;

  if (!row) {
    return false;
  }

  if (!canDeleteProject(user, row.owner_id)) {
    throw new StoreError('Only the project owner or an admin can delete this project.', 403);
  }

  return true;
}

async function upsertChat(sql: Sql, user: TeamUser, chat: Record<string, unknown>): Promise<{ revision: number }> {
  const id = str(chat.id, 'id');
  const timestamp = optStr(chat.timestamp) ?? new Date().toISOString();

  if (Number.isNaN(Date.parse(timestamp))) {
    throw new StoreError('Invalid timestamp');
  }

  const messages = json(sql, arr(chat.messages, 'messages'));

  const baseRevision =
    typeof chat.baseRevision === 'number' && Number.isInteger(chat.baseRevision) && chat.force !== true
      ? chat.baseRevision
      : null;

  const [existing] = await sql<{ id: string }[]>`select id from team_projects where id = ${id}`;

  if (!existing) {
    const [created] = await sql<{ revision: number }[]>`
      insert into team_projects (id, url_id, description, messages, timestamp, metadata, owner_id, updated_by, revision, updated_at)
      values (
        ${id}, ${optStr(chat.urlId)}, ${optStr(chat.description)}, ${messages},
        ${timestamp}, ${json(sql, chat.metadata)}, ${user.id}, ${user.id}, 1, now()
      )
      on conflict (id) do nothing
      returning revision`;

    if (created) {
      return created;
    }
  }

  await requireProjectAccess(sql, user, id, 'edit');

  const [updated] = await sql<{ revision: number }[]>`
    update team_projects set
      url_id = ${optStr(chat.urlId)},
      description = ${optStr(chat.description)},
      messages = ${messages},
      timestamp = ${timestamp},
      metadata = ${json(sql, chat.metadata)},
      revision = revision + 1,
      updated_by = ${user.id},
      updated_at = now()
    where id = ${id} ${baseRevision === null ? sql`` : sql`and revision = ${baseRevision}`}
    returning revision`;

  if (updated) {
    return updated;
  }

  const [current] = await sql<{ revision: number; updated_at: string; name: string | null }[]>`
    select p.revision, p.updated_at, u.name from team_projects p left join team_users u on u.id = p.updated_by
    where p.id = ${id}`;

  throw new StoreError('Someone else changed this project since you opened it.', 409, {
    conflict: true,
    revision: current?.revision ?? 0,
    updatedBy: current?.name ?? 'A teammate',
    updatedAt: current?.updated_at ?? null,
  });
}

type Handler = (sql: Sql, user: TeamUser, args: Record<string, unknown>) => Promise<unknown>;

/** The next free numeric project id and, when asked, a url id. Call inside the project-creation lock. */
export async function allocateProjectIds(tx: Sql, requestedUrlId: string | null, ensureUrlId: boolean) {
  const [{ max }] = await tx<{ max: string | null }[]>`
    select max(id::numeric)::text as max from team_projects where id ~ '^[0-9]+$'`;
  const used = new Set(
    (
      await tx<{ key: string }[]>`
      select id as key from team_projects union select url_id from team_projects where url_id is not null`
    ).map((row) => row.key),
  );

  /*
   * Project ids are unique across Devr (the primary key), but each organization
   * sees only its own. The original organization keeps numbering 1, 2, 3...; any
   * other gets random 12-digit ids, so an id says nothing about how many projects
   * other organizations have, and two organizations never race for the same number.
   */
  const [{ org }] = await tx<{ org: string }[]>`select coalesce(current_setting('devr.org_id', true), '') as org`;

  let next = BigInt(max ?? '0') + 1n;

  if (org && org !== DEFAULT_ORG_ID) {
    const random = () => {
      const [high, low] = crypto.getRandomValues(new Uint32Array(2));
      return 100_000_000_000n + (((BigInt(high) << 32n) | BigInt(low)) % 900_000_000_000n);
    };

    next = random();

    while (used.has(String(next))) {
      next = random();
    }
  }

  while (used.has(String(next))) {
    next++;
  }

  const id = String(next);

  let urlId: string | null = null;

  if (ensureUrlId || requestedUrlId) {
    const base = requestedUrlId || id;
    urlId = base;

    let suffix = 2;

    while (used.has(urlId)) {
      urlId = `${base}-${suffix++}`;
    }
  }

  return { id, urlId };
}

const handlers: Record<string, Handler> = {
  async hasChats(sql) {
    const [row] = await sql<{ exists: boolean }[]>`select exists(select 1 from team_projects) as exists`;
    return row.exists;
  },

  // `lite` returns only the first two messages, which is enough for the sidebar title.
  async listChats(sql, user, args) {
    const lite = args.lite === true;

    const rows = await sql<ProjectRow[]>`
      select * from (
        select
          p.id, p.url_id, p.description,
          ${lite ? sql`jsonb_path_query_array(p.messages, '$[0 to 1]')` : sql`p.messages`} as messages,
          p.timestamp, p.metadata, p.owner_id, u.name as owner_name, p.revision, p.updated_at,
          ${accessExpr(sql, user)} as access
        from team_projects p left join team_users u on u.id = p.owner_id ${memberJoin(sql, user)}
      ) visible
      where access <> 'none'
      order by updated_at desc`;

    return rows.map(toChat);
  },

  async getSelected(sql, user, args) {
    const ids = arr(args.ids, 'ids').filter((id): id is string => typeof id === 'string');

    if (ids.length === 0) {
      return [];
    }

    const rows = await sql<ProjectRow[]>`
      select ${projectColumns(sql, user)}
      from team_projects p left join team_users u on u.id = p.owner_id ${memberJoin(sql, user)}
      where p.id in ${sql(ids)}`;

    return rows.filter((row) => row.access !== 'none').map(toChat);
  },

  async getChat(sql, user, args) {
    return selectChat(sql, user, args.by === 'urlId' ? 'urlId' : 'id', str(args.key, 'key'));
  },

  async setMessages(sql, user, args) {
    return upsertChat(sql, user, args);
  },

  async getSharing(sql, user, args) {
    return getSharing(sql, user, str(args.id, 'id'));
  },

  async setSharing(sql, user, args) {
    return setSharing(sql, user, str(args.id, 'id'), args);
  },

  async deleteChat(sql, user, args) {
    const id = str(args.id, 'id');

    await sql.begin(async (tx) => {
      if (await assertCanDelete(tx as unknown as Sql, user, id)) {
        const [deleted] = await tx<{ description: string | null }[]>`
          delete from team_projects where id = ${id} returning description`;

        await audit(tx as unknown as Sql, {
          actorId: user.id,
          actorEmail: user.email,
          action: 'project.delete',
          target: deleted?.description || `project ${id}`,
        });

        // Its own hosting (if any) is archived now and removed after 7 days.
        const { archiveInfraForDeletedProjects } = await import('../infra/studio');
        await archiveInfraForDeletedProjects(tx as unknown as Sql, [id], user);
      }

      await tx`delete from team_project_snapshots where chat_id = ${id}`;
    });

    return null;
  },

  /*
   * Mirrors the IndexedDB version: numeric IDs, with IDs and URL IDs sharing one
   * route namespace. The advisory lock serializes concurrent creators across the team.
   */
  async createChat(sql, user, args) {
    const messages = arr(args.messages, 'messages');
    const requestedUrlId = optStr(args.urlId);
    const ensureUrlId = args.ensureUrlId === true;

    return sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(727002)`;

      const { id, urlId } = await allocateProjectIds(tx as unknown as Sql, requestedUrlId, ensureUrlId);

      await tx`
        insert into team_projects (id, url_id, description, messages, timestamp, metadata, owner_id)
        values (${id}, ${urlId}, ${optStr(args.description)}, ${json(tx as unknown as Sql, messages)},
                ${new Date().toISOString()}, ${json(tx as unknown as Sql, args.metadata)}, ${user.id})`;

      return { id, urlId: urlId ?? undefined };
    });
  },

  /*
   * Remix: a new project of your own from one you can open, with its conversation,
   * its latest files and its design system and skills. Sharing, the published
   * app, secrets and app data stay with the original.
   */
  async remixChat(sql, user, args) {
    const sourceKey = str(args.id, 'id');

    if ((await getProjectAccess(sql, user, sourceKey)) === 'none') {
      throw new StoreError('You do not have access to this project.', 403);
    }

    return sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(727002)`;

      const [source] = await tx<{ id: string; description: string | null; messages: unknown; metadata: unknown }[]>`
        select id, description, messages, metadata from team_projects
        where id = ${sourceKey} or url_id = ${sourceKey} order by (id = ${sourceKey}) desc limit 1`;

      if (!source) {
        throw new StoreError('Project not found.', 404);
      }

      const { id, urlId } = await allocateProjectIds(tx as unknown as Sql, null, true);
      const name = `${(source.description ?? 'Project').replace(/ \(remix( \d+)?\)$/, '')} (remix)`.slice(0, 200);

      await tx`
        insert into team_projects (id, url_id, description, messages, timestamp, metadata, owner_id)
        values (${id}, ${urlId}, ${name}, ${json(tx as unknown as Sql, source.messages ?? [])},
                ${new Date().toISOString()}, ${json(tx as unknown as Sql, source.metadata)}, ${user.id})`;

      await tx`
        insert into team_project_snapshots (chat_id, message_id, snapshot)
        select ${id}, '', snapshot from team_project_snapshots where chat_id = ${source.id} and message_id = ''`;

      await tx`
        insert into team_project_library (project_id, item_id)
        select ${id}, item_id from team_project_library where project_id = ${source.id}`;

      return { id, urlId: urlId ?? undefined, description: name };
    });
  },

  async getUrlIds(sql) {
    const rows = await sql<{ url_id: string }[]>`select url_id from team_projects where url_id is not null`;
    return rows.map((row) => row.url_id);
  },

  async getSnapshot(sql, user, args) {
    if ((await getProjectAccess(sql, user, str(args.chatId, 'chatId'))) === 'none') {
      return null;
    }

    const [row] = await sql<{ snapshot: unknown }[]>`
      select snapshot from team_project_snapshots where chat_id = ${str(args.chatId, 'chatId')} and message_id = ''`;

    return row?.snapshot ?? null;
  },

  async listArchivedSnapshotIds(sql, user, args) {
    if ((await getProjectAccess(sql, user, str(args.chatId, 'chatId'))) === 'none') {
      return [];
    }

    const rows = await sql<{ message_id: string }[]>`
      select message_id from team_project_snapshots
      where chat_id = ${str(args.chatId, 'chatId')} and message_id <> ''`;

    return rows.map((row) => row.message_id);
  },

  async getArchivedSnapshot(sql, user, args) {
    if ((await getProjectAccess(sql, user, str(args.chatId, 'chatId'))) === 'none') {
      return null;
    }

    const [row] = await sql<{ snapshot: unknown }[]>`
      select snapshot from team_project_snapshots
      where chat_id = ${str(args.chatId, 'chatId')} and message_id = ${str(args.messageId, 'messageId')}`;

    return row?.snapshot ?? null;
  },

  // The previous latest snapshot is archived under its chatIndex when a new checkpoint begins.
  async setSnapshot(sql, user, args) {
    const chatId = str(args.chatId, 'chatId');

    // A snapshot may arrive just before its project row; otherwise edit access is required.
    const [exists] = await sql`select 1 from team_projects where id = ${chatId}`;

    if (exists) {
      await requireProjectAccess(sql, user, chatId, 'edit');
    }

    const snapshot = args.snapshot as { chatIndex?: string } | undefined;

    if (!snapshot || typeof snapshot !== 'object') {
      throw new StoreError('Invalid snapshot');
    }

    await sql.begin(async (tx) => {
      const [previous] = await tx<{ snapshot: { chatIndex?: string } }[]>`
        select snapshot from team_project_snapshots where chat_id = ${chatId} and message_id = '' for update`;

      const saved = previous?.snapshot;

      if (saved?.chatIndex && saved.chatIndex !== snapshot.chatIndex) {
        await tx`
          insert into team_project_snapshots (chat_id, message_id, snapshot)
          values (${chatId}, ${saved.chatIndex}, ${json(tx as unknown as Sql, saved)})
          on conflict (org_id, chat_id, message_id) do update set snapshot = excluded.snapshot, updated_at = now()`;
      }

      await tx`
        insert into team_project_snapshots (chat_id, message_id, snapshot)
        values (${chatId}, '', ${json(tx as unknown as Sql, snapshot)})
        on conflict (org_id, chat_id, message_id) do update set snapshot = excluded.snapshot, updated_at = now()`;
    });

    return null;
  },

  async deleteSnapshot(sql, user, args) {
    const [exists] = await sql`select 1 from team_projects where id = ${str(args.chatId, 'chatId')}`;

    // After a project is deleted the client clears its leftovers; that needs no access check.
    if (exists) {
      await requireProjectAccess(sql, user, str(args.chatId, 'chatId'), 'edit');
    }

    await sql`delete from team_project_snapshots where chat_id = ${str(args.chatId, 'chatId')}`;

    return null;
  },

  /*
   * "Delete all" in a shared workspace only removes the caller's own projects,
   * so one person's settings action can never wipe the team's work. Returns the
   * deleted records so the client's undo still works.
   */
  async deleteOwnChats(sql, user) {
    return sql.begin(async (tx) => {
      const chats = await tx<ProjectRow[]>`
        select p.id, p.url_id, p.description, p.messages, p.timestamp, p.metadata, p.owner_id, null as owner_name
        from team_projects p where p.owner_id = ${user.id}`;

      const ids = chats.map((chat) => chat.id);

      if (ids.length === 0) {
        return { chats: [], snapshots: [] };
      }

      const snapshots = await tx<{ chat_id: string; message_id: string; snapshot: unknown }[]>`
        select chat_id, message_id, snapshot from team_project_snapshots where chat_id in ${tx(ids)}`;

      await tx`delete from team_project_snapshots where chat_id in ${tx(ids)}`;
      await tx`delete from team_projects where id in ${tx(ids)}`;

      const { archiveInfraForDeletedProjects } = await import('../infra/studio');
      await archiveInfraForDeletedProjects(tx as unknown as Sql, ids, user);
      await audit(tx as unknown as Sql, {
        actorId: user.id,
        actorEmail: user.email,
        action: 'project.delete',
        target: ids.length === 1 ? '1 project (reset)' : `${ids.length} projects (reset)`,
      });

      return {
        chats: chats.map((row) => {
          const { ownerId: _ownerId, ownerName: _ownerName, ...chat } = toChat(row);
          return chat;
        }),
        snapshots: snapshots.map((row) => ({
          chatId: row.message_id ? [row.chat_id, row.message_id] : row.chat_id,
          snapshot: row.snapshot,
        })),
      };
    });
  },

  /*
   * Import a backup. With `replace`, the caller's own projects are removed first.
   * A record whose ID belongs to someone else's project is skipped rather than
   * overwriting a teammate's work; a URL ID already taken is dropped.
   */
  async writeBackup(sql, user, args) {
    const chats = arr(args.chats, 'chats') as Record<string, unknown>[];
    const snapshots = Array.isArray(args.snapshots) ? (args.snapshots as Record<string, unknown>[]) : [];

    return sql.begin(async (tx) => {
      const txSql = tx as unknown as Sql;

      if (args.replace === true) {
        await tx`
          delete from team_project_snapshots
          where chat_id in (select id from team_projects where owner_id = ${user.id})`;
        await tx`delete from team_projects where owner_id = ${user.id}`;
      }

      const written = new Set<string>();

      let skipped = 0;

      for (const chat of chats) {
        const id = str(chat.id, 'id');
        const [existing] = await tx<{ owner_id: string | null }[]>`select owner_id from team_projects where id = ${id}`;

        if (existing && existing.owner_id !== user.id && !isAdminRole(user.role)) {
          skipped++;
          continue;
        }

        let urlId = optStr(chat.urlId);

        if (urlId) {
          const [taken] = await tx`select 1 from team_projects where url_id = ${urlId} and id <> ${id}`;

          if (taken) {
            urlId = null;
          }
        }

        await upsertChat(txSql, user, { ...chat, urlId });
        written.add(id);
      }

      for (const record of snapshots) {
        const key = record.chatId;
        const [chatId, messageId] = Array.isArray(key) ? [String(key[0]), String(key[1] ?? '')] : [String(key), ''];

        if (!written.has(chatId)) {
          continue;
        }

        await tx`
          insert into team_project_snapshots (chat_id, message_id, snapshot)
          values (${chatId}, ${messageId}, ${json(txSql, record.snapshot)})
          on conflict (org_id, chat_id, message_id) do update set snapshot = excluded.snapshot, updated_at = now()`;
      }

      return { written: written.size, skipped };
    });
  },
};

/* ---------- sharing ---------- */

export interface ProjectSharing {
  canManage: boolean;

  /** May invite new people to the team (owner or admin): the Share dialog links to Team only then. */
  canInviteToTeam: boolean;
  teamAccess: 'edit' | 'view' | 'none';
  owner: { id: string; name: string } | null;

  /** People added to this project; their emails only for those who can change sharing. */
  members: { userId: string; name: string; email?: string; role: 'editor' | 'viewer' }[];

  /** Everyone who could be added (with emails), only for those who can change sharing; empty otherwise. */
  teammates: { id: string; name: string; email: string }[];
}

/*
 * The Share dialog. Anyone who can see the project sees who has access to it (names
 * and roles). The team's roster and people's email addresses are only for those who
 * can change sharing (the project owner or an admin).
 */
async function getSharing(sql: Sql, user: TeamUser, id: string): Promise<ProjectSharing> {
  const access = await requireProjectAccess(sql, user, id, 'view');
  const canManage = access === 'owner';

  const [project] = await sql<
    { team_access: 'edit' | 'view' | 'none'; owner_id: string | null; owner_name: string | null }[]
  >`
    select p.team_access, p.owner_id, u.name as owner_name
    from team_projects p left join team_users u on u.id = p.owner_id where p.id = ${id}`;

  const members = await sql<{ user_id: string; name: string; email: string; role: 'editor' | 'viewer' }[]>`
    select m.user_id, u.name, u.email, m.role from team_project_members m join team_users u on u.id = m.user_id
    where m.project_id = ${id} order by u.name`;

  const teammates = canManage
    ? await sql<{ id: string; name: string; email: string }[]>`
        select id, name, email from team_users where disabled = false order by name`
    : [];

  return {
    canManage,
    canInviteToTeam: isAdminRole(user.role),
    teamAccess: project.team_access,
    owner: project.owner_id ? { id: project.owner_id, name: project.owner_name ?? 'Unknown' } : null,
    members: members.map((row) => ({
      userId: row.user_id,
      name: row.name,
      ...(canManage ? { email: row.email } : {}),
      role: row.role,
    })),
    teammates,
  };
}

async function setSharing(sql: Sql, user: TeamUser, id: string, args: Record<string, unknown>) {
  if ((await getProjectAccess(sql, user, id)) !== 'owner') {
    throw new StoreError('Only the project owner or an admin can change sharing.', 403);
  }

  const teamAccess = args.teamAccess;

  if (teamAccess !== 'edit' && teamAccess !== 'view' && teamAccess !== 'none') {
    throw new StoreError('Invalid team access');
  }

  const members = (Array.isArray(args.members) ? args.members : [])
    .filter(
      (member): member is { userId: string; role: 'editor' | 'viewer' } =>
        !!member &&
        typeof member === 'object' &&
        typeof (member as { userId?: unknown }).userId === 'string' &&
        /^[0-9a-f-]{36}$/i.test((member as { userId: string }).userId) &&
        ['editor', 'viewer'].includes((member as { role?: string }).role ?? ''),
    )
    .slice(0, 200);

  await sql.begin(async (tx) => {
    await tx`update team_projects set team_access = ${teamAccess} where id = ${id}`;
    await tx`delete from team_project_members where project_id = ${id}`;

    for (const member of members) {
      await tx`
        insert into team_project_members (project_id, user_id, role, added_by)
        select ${id}, u.id, ${member.role}, ${user.id} from team_users u where u.id = ${member.userId}
        on conflict do nothing`;
    }

    await audit(tx as unknown as Sql, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'project.share',
      target: `project ${id}: team ${teamAccess}, ${members.length} people`,
    });
  });

  return getSharing(sql, user, id);
}

export async function runStoreOperation(sql: Sql, user: TeamUser, op: unknown, args: unknown): Promise<unknown> {
  if (typeof op !== 'string' || !Object.hasOwn(handlers, op)) {
    throw new StoreError('Unknown operation');
  }

  return handlers[op](sql, user, (args && typeof args === 'object' ? args : {}) as Record<string, unknown>);
}
