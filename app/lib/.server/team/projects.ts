import { appUrl } from './apps';
import type { TeamUser } from './auth';
import type { Sql, TeamEnv } from './sql';
import { canDeleteProject, isAdminRole } from '~/lib/team/roles';

/*
 * Cards for the Projects page: every project the user can open, with who owns
 * it, who touched it last, whether it is published and who is in it right now.
 */

export interface ProjectCard {
  id: string;
  ref: string;
  name: string;
  prompt: string | null;
  owner: string | null;
  mine: boolean;
  access: 'owner' | 'edit' | 'view';
  canDelete: boolean;
  updatedAt: string;
  updatedBy: string | null;
  messageCount: number;
  app: { slug: string; live: boolean; url: string | null } | null;
  here: string[];
}

interface Row {
  id: string;
  ref: string;
  description: string | null;
  first_message: unknown;
  owner_id: string | null;
  owner_name: string | null;
  updated_at: string;
  updated_by_name: string | null;
  message_count: number;
  access: 'owner' | 'edit' | 'view' | 'none';
  app_slug: string | null;
  app_live: boolean | null;
  app_dev: boolean | null;
  here: string[] | null;
}

function promptText(message: unknown): string | null {
  if (!message || typeof message !== 'object') {
    return null;
  }

  const { content, parts } = message as { content?: unknown; parts?: unknown };

  let text = typeof content === 'string' ? content : '';

  if (!text && Array.isArray(parts)) {
    text = parts.map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text) : '')).join(' ');
  }

  // Strip the model/provider header devr prepends and any hidden markup.
  text = text
    .replace(/^\[Model: [^\]]*\]\s*/i, '')
    .replace(/^\[Provider: [^\]]*\]\s*/i, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return text ? text.slice(0, 180) : null;
}

export async function listProjectCards(sql: Sql, env: TeamEnv, user: TeamUser): Promise<ProjectCard[]> {
  const rows = await sql<Row[]>`
    select * from (
      select p.id, coalesce(p.url_id, p.id) as ref, p.description, p.messages -> 0 as first_message,
        p.owner_id, o.name as owner_name, p.updated_at, ub.name as updated_by_name,
        jsonb_array_length(p.messages)::int as message_count,
        case
          when ${isAdminRole(user.role)} or p.owner_id = ${user.id} or p.owner_id is null then 'owner'
          when m.role = 'editor' or p.team_access = 'edit' then 'edit'
          when m.role = 'viewer' or p.team_access = 'view' then 'view'
          else 'none'
        end as access,
        a.slug as app_slug,
        exists(select 1 from studio_app_envs e where e.app_id = a.id and e.env = 'prod') as app_live,
        exists(select 1 from studio_app_envs e where e.app_id = a.id and e.env = 'dev') as app_dev,
        (select array_agg(pu.name order by pu.name) from team_presence pr join team_users pu on pu.id = pr.user_id
          where pr.project_id = p.id and pr.user_id <> ${user.id}
            and pr.seen_at > now() - interval '35 seconds') as here
      from team_projects p
      left join team_users o on o.id = p.owner_id
      left join team_users ub on ub.id = p.updated_by
      left join team_project_members m on m.project_id = p.id and m.user_id = ${user.id}
      left join studio_apps a on a.project_id = p.id
    ) visible
    where access <> 'none'
    order by updated_at desc
    limit 500`;

  return rows.map((row) => {
    const prompt = promptText(row.first_message);
    const published = Boolean(row.app_slug && (row.app_live || row.app_dev));

    return {
      id: row.id,
      ref: row.ref,
      name: row.description?.trim() || prompt?.slice(0, 60) || 'Untitled project',
      prompt,
      owner: row.owner_name,
      mine: row.owner_id === user.id,
      access: row.access as ProjectCard['access'],
      canDelete: canDeleteProject(user, row.owner_id),
      updatedAt: new Date(row.updated_at).toISOString(),
      updatedBy: row.updated_by_name,
      messageCount: row.message_count,
      app:
        published && row.app_slug
          ? {
              slug: row.app_slug,
              live: Boolean(row.app_live),
              url: appUrl(env, row.app_slug, row.app_live ? 'prod' : 'dev'),
            }
          : null,
      here: row.here ?? [],
    };
  });
}
