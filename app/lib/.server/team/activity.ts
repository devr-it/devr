import type { TeamUser } from './auth';
import type { Sql } from './sql';
import { getProjectAccess } from './store';

/*
 * A project's history, gathered from the tables that already record it:
 * creation, the latest save, people added, releases and environment changes
 * of its app, and sharing changes from the audit log.
 */

export interface ActivityEvent {
  at: string;
  who: string | null;
  kind: 'created' | 'saved' | 'member' | 'release' | 'deploy' | 'share';
  text: string;
}

export class ActivityError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export async function getActivity(sql: Sql, user: TeamUser, key: string): Promise<ActivityEvent[]> {
  const access = await getProjectAccess(sql, user, key);

  if (access === 'none') {
    throw new ActivityError('Project not found', 404);
  }

  const [project] = await sql<
    {
      id: string;
      created_at: string;
      updated_at: string;
      owner: string | null;
      editor: string | null;
      revision: number;
    }[]
  >`
    select p.id, p.created_at, p.updated_at, p.revision, o.name as owner, e.name as editor
    from team_projects p
    left join team_users o on o.id = p.owner_id
    left join team_users e on e.id = p.updated_by
    where p.id = ${key} or p.url_id = ${key}
    order by (p.id = ${key}) desc limit 1`;

  if (!project) {
    throw new ActivityError('Project not found', 404);
  }

  const events: ActivityEvent[] = [
    { at: project.created_at, who: project.owner, kind: 'created', text: 'created the project' },
  ];

  if (new Date(project.updated_at).getTime() - new Date(project.created_at).getTime() > 1000) {
    events.push({
      at: project.updated_at,
      who: project.editor ?? project.owner,
      kind: 'saved',
      text: `saved the latest changes${project.revision ? ` (version ${project.revision})` : ''}`,
    });
  }

  const members = await sql<{ created_at: string; role: string; name: string; added_by: string | null }[]>`
    select m.created_at, m.role, u.name, a.name as added_by
    from team_project_members m
    join team_users u on u.id = m.user_id
    left join team_users a on a.id = m.added_by
    where m.project_id = ${project.id}`;

  for (const member of members) {
    events.push({
      at: member.created_at,
      who: member.added_by,
      kind: 'member',
      text: `added ${member.name} as ${member.role}`,
    });
  }

  const releases = await sql<{ number: number; created_at: string; name: string | null; slug: string }[]>`
    select r.number, r.created_at, u.name, a.slug
    from studio_app_releases r
    join studio_apps a on a.id = r.app_id
    left join team_users u on u.id = r.created_by
    where a.project_id = ${project.id}
    order by r.created_at desc limit 30`;

  for (const release of releases) {
    events.push({
      at: release.created_at,
      who: release.name,
      kind: 'release',
      text: `published release #${release.number}`,
    });
  }

  const slug = releases[0]?.slug;

  if (slug) {
    const deploys = await sql<{ at: string; action: string; target: string | null; name: string | null }[]>`
      select a.at, a.action, a.target, u.name
      from team_audit a left join team_users u on u.id = a.actor_id
      where a.action in ('app.promote', 'app.rollback') and a.target like ${`${slug} %`}
      order by a.at desc limit 30`;

    for (const deploy of deploys) {
      const detail = (deploy.target ?? '').slice(slug.length + 1);
      events.push({
        at: deploy.at,
        who: deploy.name,
        kind: 'deploy',
        text: deploy.action === 'app.promote' ? `promoted ${detail} to Prod` : `rolled back ${detail}`,
      });
    }
  }

  const shares = await sql<{ at: string; target: string | null; name: string | null }[]>`
    select a.at, a.target, u.name
    from team_audit a left join team_users u on u.id = a.actor_id
    where a.action = 'project.share' and a.target like ${`project ${project.id}:%`}
    order by a.at desc limit 20`;

  for (const share of shares) {
    const detail = (share.target ?? '').split(': ')[1] ?? '';
    events.push({ at: share.at, who: share.name, kind: 'share', text: `changed sharing (${detail})` });
  }

  return events
    .map((event) => ({ ...event, at: new Date(event.at).toISOString() }))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 80);
}
