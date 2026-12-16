import { appUrl, resolveProject } from './apps';
import type { TeamUser } from './auth';
import { audit, type RequestMeta } from './security';
import { withOrg, withSystem, type Sql, type TeamEnv } from './sql';
import { allocateProjectIds, getProjectAccess } from './store';
import { getMessageText, type AnyMessage } from '~/lib/persistence/messageMigration';
import { briefCard, isAppCategory, type AppCategory } from '~/lib/team/brief';
import { isAdminRole } from '~/lib/team/roles';
import {
  buildRemixMessages,
  filesFromMessages,
  isShareToken,
  newShareToken,
  remixName,
  selectRemixFiles,
  type AppListing,
} from '~/lib/team/viral';

/*
 * How apps spread, on the database side:
 *  - Remix: an owner marks an app remixable; anyone signed in to this Studio
 *    can then start a project from a copy of its code (never its data, users
 *    or secrets), with the original credited. Teammates who can already open
 *    the project can remix it without the flag.
 *  - Share links: a read-only link to the app's Dev version, with a share card.
 *  - The "Made with Devr" badge setting, read by the app host.
 */

export class ShareError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/* ---------- workspace preference: the badge ---------- */

export interface WorkspacePrefs {
  madeWithBadge: boolean;
}

export async function getWorkspacePrefs(sql: Sql): Promise<WorkspacePrefs> {
  const [row] = await sql<{ made_with_badge: boolean }[]>`select made_with_badge from workspace_prefs where id = 1`;

  return { madeWithBadge: row?.made_with_badge ?? true };
}

export async function setMadeWithBadge(sql: Sql, user: TeamUser, value: unknown, meta?: RequestMeta) {
  if (!isAdminRole(user.role)) {
    throw new ShareError('Only an admin can change this.', 403);
  }

  if (typeof value !== 'boolean') {
    throw new ShareError('Choose on or off.');
  }

  await sql`
    insert into workspace_prefs (id, made_with_badge, updated_by)
    values (1, ${value}, ${user.id})
    on conflict (org_id, id) do update set made_with_badge = excluded.made_with_badge,
      updated_by = excluded.updated_by, updated_at = now()`;

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'workspace.badge',
    target: value ? 'Made with Devr badge on' : 'Made with Devr badge off',
    ip: meta?.ip,
  });

  return { madeWithBadge: value };
}

/* ---------- briefs ---------- */

/** Title, summary and category from each project's product brief (first request). */
async function briefCards(sql: Sql, projectIds: string[]) {
  const cards = new Map<string, NonNullable<ReturnType<typeof briefCard>>>();

  if (projectIds.length === 0) {
    return cards;
  }

  const rows = await sql<{ id: string; message: AnyMessage }[]>`
    select p.id, m.value as message
    from team_projects p
    cross join lateral (
      select p.messages->g as value from generate_series(0, least(jsonb_array_length(p.messages), 8) - 1) as g
      where p.messages->g->>'role' = 'user' and (p.messages->g)::text like '%devr-brief%'
      order by g limit 1
    ) m
    where p.id in ${sql(projectIds)}`;

  for (const row of rows) {
    const card = briefCard(getMessageText(row.message));

    if (card) {
      cards.set(row.id, card);
    }
  }

  return cards;
}

/* ---------- the apps behind the public pages ---------- */

interface AppRow {
  id: string;
  slug: string;
  name: string;
  project_id: string;
  project_name: string | null;
  author: string | null;
  remixable: boolean;
  category: string | null;
  summary: string | null;
  remix_count: number;
  has_prod: boolean;
  has_dev: boolean;
}

const appColumns = (sql: Sql) => sql`
  a.id, a.slug, a.name, a.project_id, p.description as project_name, coalesce(owner.name, creator.name) as author,
  a.remixable, a.category, a.summary, a.remix_count,
  exists (select 1 from studio_app_envs e where e.app_id = a.id and e.env = 'prod') as has_prod,
  exists (select 1 from studio_app_envs e where e.app_id = a.id and e.env = 'dev') as has_dev`;

const appJoins = (sql: Sql) => sql`
  from studio_apps a
  join team_projects p on p.id = a.project_id
  left join team_users owner on owner.id = p.owner_id
  left join team_users creator on creator.id = a.created_by`;

/* ---------- an app's listing (Share panel) ---------- */

const RANK = { none: 0, view: 1, edit: 2, owner: 3 } as const;

async function appForProject(sql: Sql, user: TeamUser, projectKey: unknown) {
  const project = await resolveProject(sql, projectKey);
  const access = await getProjectAccess(sql, user, project.id);

  if (access === 'none') {
    throw new ShareError('Unknown project.', 404);
  }

  const [app] = await sql<
    {
      id: string;
      slug: string;
      name: string;
      remixable: boolean;
      category: string | null;
      summary: string | null;
      share_token: string | null;
      has_dev: boolean;
    }[]
  >`
    select a.id, a.slug, a.name, a.remixable, a.category, a.summary, a.share_token,
      exists (select 1 from studio_app_envs e where e.app_id = a.id and e.env = 'dev') as has_dev
    from studio_apps a where a.project_id = ${project.id}`;

  const canManage = isAdminRole(user.role) || project.owner_id === user.id || project.owner_id === null;

  return { project, app: app ?? null, access, canManage, canShare: RANK[access] >= RANK.edit };
}

export async function getListing(sql: Sql, env: TeamEnv, user: TeamUser, projectKey: unknown) {
  const { project, app, canManage, canShare } = await appForProject(sql, user, projectKey);

  if (!app) {
    return null;
  }

  const card = (await briefCards(sql, [project.id])).get(project.id);

  const listing: AppListing = {
    slug: app.slug,
    name: project.description || app.name,
    remixable: app.remixable,
    category: isAppCategory(app.category) ? app.category : (card?.category ?? 'Other'),
    summary: app.summary ?? '',
    briefSummary: card?.summary ?? '',
    shareToken: canShare ? app.share_token : null,
    devUrl: appUrl(env, app.slug, 'dev'),
    hasDev: app.has_dev,
    canManage,
    canShare,
  };

  return listing;
}

export async function updateListing(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  projectKey: unknown,
  patch: Record<string, unknown>,
  meta?: RequestMeta,
) {
  const { app, canManage } = await appForProject(sql, user, projectKey);

  if (!app) {
    throw new ShareError('Publish the app to Dev first.', 409);
  }

  if (!canManage) {
    throw new ShareError('Only the project owner or an admin can change how this app is shared.', 403);
  }

  const remixable = typeof patch.remixable === 'boolean' ? patch.remixable : app.remixable;
  const category = isAppCategory(patch.category) ? patch.category : app.category;

  const summary =
    typeof patch.summary === 'string' ? patch.summary.replace(/\s+/g, ' ').trim().slice(0, 280) || null : app.summary;

  await sql`
    update studio_apps set remixable = ${remixable}, category = ${category}, summary = ${summary}
    where id = ${app.id}`;

  if (remixable !== app.remixable) {
    await audit(sql, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'app.listing',
      target: `${app.slug}: ${remixable ? 'remixable' : 'not remixable'}`,
      ip: meta?.ip,
    });
  }

  return getListing(sql, env, user, projectKey);
}

export async function setShareLink(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  projectKey: unknown,
  op: 'create' | 'revoke',
  meta?: RequestMeta,
) {
  const { app, canShare } = await appForProject(sql, user, projectKey);

  if (!app || !app.has_dev) {
    throw new ShareError('Publish the app to Dev first, then share it.', 409);
  }

  if (!canShare) {
    throw new ShareError('You can view this project but not share it. Ask the owner for edit access.', 403);
  }

  if (op === 'create' && !app.share_token) {
    await sql`update studio_apps set share_token = ${newShareToken()} where id = ${app.id} and share_token is null`;
  } else if (op === 'revoke') {
    await sql`update studio_apps set share_token = null where id = ${app.id}`;
  }

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: op === 'create' ? 'app.share' : 'app.unshare',
    target: app.slug,
    ip: meta?.ip,
  });

  return getListing(sql, env, user, projectKey);
}

/* ---------- public pages: remix and share ---------- */

export interface PublicApp {
  slug: string;
  name: string;
  summary: string;
  category: AppCategory;
  author: string | null;
  remixable: boolean;
  remixCount: number;
  previewUrl: string | null;
}

async function publicApp(sql: Sql, env: TeamEnv, where: ReturnType<Sql>, preferDev = false) {
  const [row] = await sql<AppRow[]>`
    select ${appColumns(sql)}
    ${appJoins(sql)}
    where ${where}`;

  if (!row || !(row.has_dev || row.has_prod)) {
    return null;
  }

  const card = (await briefCards(sql, [row.project_id])).get(row.project_id);

  const result: PublicApp = {
    slug: row.slug,
    name: row.project_name || card?.title || row.name,
    summary: row.summary || card?.summary || '',
    category: isAppCategory(row.category) ? row.category : (card?.category ?? 'Other'),
    author: row.author,
    remixable: row.remixable,
    remixCount: row.remix_count,
    previewUrl: appUrl(env, row.slug, preferDev && row.has_dev ? 'dev' : row.has_prod ? 'prod' : 'dev'),
  };

  return result;
}

/** The public remix page of an app: only when its owner made it remixable. */
export async function getRemixPage(sql: Sql, env: TeamEnv, slug: unknown) {
  if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug)) {
    return null;
  }

  return publicApp(sql, env, sql`a.slug = ${slug} and a.remixable`);
}

/** A share link's app, showing its Dev version. */
export async function getSharePage(sql: Sql, env: TeamEnv, token: unknown) {
  if (!isShareToken(token)) {
    return null;
  }

  return publicApp(sql, env, sql`a.share_token = ${token}`, true);
}

/** Name and summary for a share card: remixable apps by slug, any shared app by token. */
export async function ogCardFor(sql: Sql, env: TeamEnv, kind: unknown, key: unknown) {
  if (kind === 'share') {
    return getSharePage(sql, env, key);
  }

  if (kind === 'app' && typeof key === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(key)) {
    return publicApp(sql, env, sql`a.slug = ${key} and a.remixable`);
  }

  return null;
}

/* ---------- remix ---------- */

/**
 * A new project for `user` from a copy of the app's code: the project's latest
 * saved files, with secret files, data files, build output and keys inside
 * files left out. The app's records, users, uploads, project secrets and
 * conversation stay with the original.
 */
export async function remixApp(env: TeamEnv, user: TeamUser, slug: unknown, meta?: RequestMeta) {
  if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug)) {
    throw new ShareError('Unknown app.', 404);
  }

  /*
   * The app may belong to another organization (a public remix link): its code is
   * read in its own organization, and the copy is made in the person's. Only a
   * remixable app crosses organizations; library items stay with their own.
   */
  const sourceOrg = await publicAppOrg(env, { slug, viewerOrgId: user.orgId ?? null });

  if (!sourceOrg) {
    throw new ShareError('Unknown app.', 404);
  }

  const sameOrg = sourceOrg === user.orgId;

  const source = await withOrg(env, sourceOrg, async (sql) => {
    const [app] = await sql<
      {
        id: string;
        name: string;
        remixable: boolean;
        project_id: string;
        project_name: string | null;
        author: string | null;
      }[]
    >`
      select a.id, a.name, a.remixable, a.project_id, p.description as project_name,
        coalesce(owner.name, creator.name) as author
      ${appJoins(sql)}
      where a.slug = ${slug}`;

    if (!app) {
      throw new ShareError('Unknown app.', 404);
    }

    if (!app.remixable && (!sameOrg || (await getProjectAccess(sql, user, app.project_id)) === 'none')) {
      throw new ShareError('The owner of this app has not made it remixable.', 403);
    }

    const [saved] = await sql<{ snapshot: { files?: Record<string, never> } | null; messages: unknown[] }[]>`
      select s.snapshot, p.messages
      from team_projects p
      left join team_project_snapshots s on s.chat_id = p.id and s.message_id = ''
      where p.id = ${app.project_id}`;

    const library = sameOrg
      ? (
          await sql<{ item_id: string }[]>`
            select item_id from team_project_library where project_id = ${app.project_id}`
        ).map((row) => row.item_id)
      : [];

    return { app, saved, library };
  });

  const { app, saved, library } = source;

  const sourceFiles =
    saved?.snapshot?.files && Object.keys(saved.snapshot.files).length > 0
      ? saved.snapshot.files
      : filesFromMessages(Array.isArray(saved?.messages) ? saved.messages : []);

  const selection = selectRemixFiles(sourceFiles);

  if (selection.files.length === 0) {
    throw new ShareError('This app has no saved code to remix yet.', 409);
  }

  const appName = app.project_name || app.name;
  const messages = await buildRemixMessages(selection.files, { appName, author: app.author, slug });
  const name = remixName(appName);

  const created = await withOrg(env, user.orgId ?? '', async (sql) => {
    const made = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(727002)`;

      const { id, urlId } = await allocateProjectIds(tx as unknown as Sql, null, true);

      await tx`
        insert into team_projects (id, url_id, description, messages, timestamp, metadata, owner_id, remix_of)
        values (${id}, ${urlId}, ${name}, ${tx.json(messages as never)}, ${new Date().toISOString()}, null,
          ${user.id}, ${sameOrg ? app.id : null})`;

      // The design system and skills it was built with come along (library items of the same organization).
      if (library.length) {
        await tx`
          insert into team_project_library (project_id, item_id)
          select ${id}, id from team_library where id in ${tx(library)}`;
      }

      return { id, urlId: urlId ?? id };
    });

    await audit(sql, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'app.remix',
      target: `${slug} → project ${made.id}`,
      ip: meta?.ip,
      detail: { files: selection.files.length, skipped: selection.skipped, redacted: selection.redacted },
    });

    return made;
  });

  await withOrg(
    env,
    sourceOrg,
    (sql) => sql`update studio_apps set remix_count = remix_count + 1 where id = ${app.id}`,
  );

  return { ...created, name, files: selection.files.length, skipped: selection.skipped, redacted: selection.redacted };
}

/**
 * The organization of an app reached from outside it (remix page, share link,
 * share card), on the system path: only the organization's id comes back, and
 * only for an app that is public that way (remixable by slug, shared by token),
 * or by slug when the viewer's own organization owns it.
 */
export async function publicAppOrg(
  env: TeamEnv,
  by: { slug: string; viewerOrgId?: string | null; remixableOnly?: boolean } | { token: string },
): Promise<string | null> {
  if ('token' in by) {
    if (!isShareToken(by.token)) {
      return null;
    }

    const [row] = await withSystem(
      env,
      'apps.lookup',
      (sql) => sql<{ org_id: string }[]>`select org_id from studio_apps where share_token = ${by.token}`,
    );

    return row?.org_id ?? null;
  }

  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(by.slug)) {
    return null;
  }

  const viewer = by.remixableOnly ? null : (by.viewerOrgId ?? null);

  const [row] = await withSystem(
    env,
    'apps.lookup',
    (sql) => sql<{ org_id: string }[]>`
      select org_id from studio_apps
      where slug = ${by.slug} and (remixable or org_id = ${viewer}::text)`,
  );

  return row?.org_id ?? null;
}
