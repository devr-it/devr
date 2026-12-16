import type { TeamUser } from './auth';
import type { Sql } from './sql';
import { getProjectAccess } from './store';

/*
 * Presence: each open project tab sends a heartbeat every ~12 s. Anyone seen in
 * the last 35 s is "here". The answer also carries the project's current
 * revision, so a tab can tell when a teammate has saved newer work.
 */

const HERE_SECONDS = 35;

export interface PresenceState {
  users: { id: string; name: string; generating: boolean }[];
  revision: number;
  updatedBy: string | null;
}

export async function heartbeat(
  sql: Sql,
  user: TeamUser,
  projectKey: string,
  generating: boolean,
  leave: boolean,
): Promise<PresenceState | null> {
  const [project] = await sql<{ id: string; revision: number; updated_by_name: string | null }[]>`
    select p.id, p.revision, u.name as updated_by_name
    from team_projects p left join team_users u on u.id = p.updated_by
    where p.id = ${projectKey} or p.url_id = ${projectKey}
    order by (p.id = ${projectKey}) desc limit 1`;

  if (!project || (await getProjectAccess(sql, user, project.id)) === 'none') {
    return null;
  }

  if (leave) {
    await sql`delete from team_presence where project_id = ${project.id} and user_id = ${user.id}`;
    return null;
  }

  await sql`
    insert into team_presence (project_id, user_id, generating, seen_at)
    values (${project.id}, ${user.id}, ${generating}, now())
    on conflict (project_id, user_id) do update set generating = excluded.generating, seen_at = now()`;

  // Housekeeping: old rows are useless; trim them now and then.
  if (Math.random() < 0.02) {
    await sql`delete from team_presence where seen_at < now() - interval '1 day'`;
  }

  const users = await sql<{ id: string; name: string; generating: boolean }[]>`
    select u.id, u.name, pr.generating
    from team_presence pr join team_users u on u.id = pr.user_id
    where pr.project_id = ${project.id} and pr.user_id <> ${user.id}
      and pr.seen_at > now() - make_interval(secs => ${HERE_SECONDS})
    order by u.name`;

  return { users, revision: project.revision, updatedBy: project.updated_by_name };
}
