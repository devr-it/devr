import type { LoaderFunctionArgs } from 'react-router';
import { listLibrary } from '~/lib/.server/team/library';
import { listProjectCards } from '~/lib/.server/team/projects';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';

const noStore = { 'Cache-Control': 'no-store' };

// GET: what the ⌘K palette can jump to — the user's projects and library items.
export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
  }

  const { projects, library } = await withSql(env, async (sql) => ({
    projects: await listProjectCards(sql, env, user),
    library: await listLibrary(sql, user),
  }));

  return Response.json(
    {
      projects: projects.slice(0, 200).map((project) => ({
        ref: project.ref,
        name: project.name,
        updatedAt: project.updatedAt,
        live: Boolean(project.app?.live),
        slug: project.app?.slug ?? null,
      })),
      library: library.map((item) => ({ id: item.id, kind: item.kind, name: item.name, icon: item.icon })),
    },
    { headers: noStore },
  );
}
