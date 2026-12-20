import type { Sql } from '~/lib/.server/team/sql';
import { getMessageText, type AnyMessage } from '~/lib/common/messages/conversation';
import { briefFactsFromMarkdown } from '~/lib/team/brief';
import { detectAppFacts, type AppFacts } from '~/lib/team/hosting';
import { deriveAppNeeds, type AppNeeds, type BriefFacts } from '~/lib/team/stack-advice';

/*
 * What each app needs, for "Pick for me": the few project files that say what
 * kind of app it is (from the saved snapshot) and the structured facts of its
 * product brief (stored in the first request as a comment). One query each,
 * for any number of apps, reading only those files out of the snapshot.
 */

export interface AppInputs {
  needs: AppNeeds;

  /** Null when the project has no saved files yet. */
  facts: AppFacts | null;
}

const FILES = ['package.json', 'requirements.txt', 'pyproject.toml', 'studio.backend.json'] as const;

export async function loadAppInputs(sql: Sql, projectIds: string[]): Promise<Record<string, AppInputs>> {
  if (projectIds.length === 0) {
    return {};
  }

  const [snapshots, briefs] = await Promise.all([
    sql<
      {
        chat_id: string;
        package_json: string | null;
        requirements: string | null;
        pyproject: string | null;
        backend: string | null;
      }[]
    >`
      select chat_id,
        snapshot->'files'->'/home/project/package.json'->>'content' as package_json,
        snapshot->'files'->'/home/project/requirements.txt'->>'content' as requirements,
        snapshot->'files'->'/home/project/pyproject.toml'->>'content' as pyproject,
        snapshot->'files'->'/home/project/studio.backend.json'->>'content' as backend
      from team_project_snapshots where chat_id in ${sql(projectIds)} and message_id = ''`,
    sql<{ id: string; message: AnyMessage }[]>`
      select p.id, m.value as message
      from team_projects p
      cross join lateral (
        -- The brief rides on the first request: look at the first few messages only, not a long chat.
        select p.messages->g as value from generate_series(0, least(jsonb_array_length(p.messages), 8) - 1) as g
        where p.messages->g->>'role' = 'user' and (p.messages->g)::text like '%devr-brief%'
        order by g limit 1
      ) m
      where p.id in ${sql(projectIds)}`,
  ]);

  const briefById = new Map<string, BriefFacts>();

  for (const row of briefs) {
    const facts = briefFactsFromMarkdown(getMessageText(row.message));

    if (facts) {
      briefById.set(row.id, facts);
    }
  }

  const filesById = new Map<string, Record<string, string>>();

  for (const row of snapshots) {
    const values = [row.package_json, row.requirements, row.pyproject, row.backend];
    const files: Record<string, string> = {};

    FILES.forEach((name, index) => {
      if (typeof values[index] === 'string') {
        files[name] = values[index] as string;
      }
    });

    filesById.set(row.chat_id, files);
  }

  return Object.fromEntries(
    projectIds.map((id) => {
      const files = filesById.get(id) ?? null;

      return [
        id,
        {
          needs: deriveAppNeeds(files, briefById.get(id) ?? null),
          facts: files ? detectAppFacts(files) : null,
        },
      ];
    }),
  );
}
