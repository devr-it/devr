import type { GithubExportSummary } from '../../team/hosting.ts';
import type { Sql } from '../team/sql.ts';

/*
 * Storage for "Where your apps go" (tables in schema.ts). Used by the Studio
 * and by the worker, so it only uses erasable TypeScript and `.ts` imports.
 * Nothing stored here is a secret.
 */

export interface WorkspaceHostingRow {
  /** Null until an admin saves a default stack. */
  stack: unknown;
  github: unknown;

  /** Pick for me settings ({strategy, mode}); null until saved. */
  choice?: unknown;
}

export interface ProjectHostingRow {
  override: unknown;
  export: GithubExportSummary | null;

  /** The app's own way of choosing: 'pick', 'manual', or null (follow the workspace). */
  choice?: string | null;
}

export type ExportPatch = Partial<GithubExportSummary>;

export interface HostingStore {
  loadWorkspace(): Promise<WorkspaceHostingRow>;
  saveWorkspace(patch: { stack?: unknown; github?: unknown; choice?: unknown }, userId: string | null): Promise<void>;
  loadProject(projectId: string): Promise<ProjectHostingRow>;
  loadProjects(projectIds: string[]): Promise<Record<string, ProjectHostingRow>>;
  setOverride(projectId: string, override: Record<string, string>, choice?: string | null): Promise<void>;
  updateExport(projectId: string, patch: ExportPatch): Promise<void>;
}

const EXPORT_COLUMNS: Record<keyof GithubExportSummary, string> = {
  status: 'export_status',
  where: 'export_where',
  repoUrl: 'export_repo_url',
  commitUrl: 'export_commit_url',
  branch: 'export_branch',
  error: 'export_error',
  publishedAt: 'exported_at',
};

function iso(value: unknown): string | null {
  if (value instanceof Date) {
    return value.toISOString();
  }

  return typeof value === 'string' ? value : null;
}

function rowToProject(row: Record<string, unknown> | undefined): ProjectHostingRow {
  if (!row) {
    return { override: {}, export: null, choice: null };
  }

  const status = row.export_status as GithubExportSummary['status'] | null;

  return {
    override: row.stack_override ?? {},
    choice: (row.choice as string | null) ?? null,
    export: status
      ? {
          status,
          where: String(row.export_where ?? ''),
          repoUrl: (row.export_repo_url as string | null) ?? null,
          commitUrl: (row.export_commit_url as string | null) ?? null,
          branch: (row.export_branch as string | null) ?? null,
          error: (row.export_error as string | null) ?? null,
          publishedAt: iso(row.exported_at),
        }
      : null,
  };
}

export function sqlHostingStore(sql: Sql): HostingStore {
  const json = (value: unknown) => sql.json(value as Parameters<Sql['json']>[0]);

  return {
    async loadWorkspace() {
      const [row] = await sql<{ stack: unknown; github: unknown; choice: unknown }[]>`
        select stack, github, choice from workspace_hosting where id = 1`;

      return { stack: row?.stack ?? null, github: row?.github ?? {}, choice: row?.choice ?? null };
    },

    async saveWorkspace(patch, userId) {
      const current = await this.loadWorkspace();
      const stack = patch.stack === undefined ? current.stack : patch.stack;
      const github = patch.github === undefined ? current.github : patch.github;
      const choice = patch.choice === undefined ? (current.choice ?? null) : patch.choice;

      await sql`
        insert into workspace_hosting (id, stack, github, choice, updated_by, updated_at)
        values (1, ${stack === null ? null : json(stack)}, ${json(github ?? {})},
          ${choice === null ? null : json(choice)}, ${userId}, now())
        on conflict (org_id, id) do update set stack = excluded.stack, github = excluded.github, choice = excluded.choice,
          updated_by = excluded.updated_by, updated_at = now()`;
    },

    async loadProject(projectId) {
      const [row] = await sql<Record<string, unknown>[]>`
        select * from project_hosting where project_id = ${projectId}`;

      return rowToProject(row);
    },

    async loadProjects(projectIds) {
      if (projectIds.length === 0) {
        return {};
      }

      const rows = await sql<Record<string, unknown>[]>`
        select * from project_hosting where project_id in ${sql(projectIds)}`;

      return Object.fromEntries(rows.map((row) => [String(row.project_id), rowToProject(row)]));
    },

    async setOverride(projectId, override, choice = null) {
      await sql`
        insert into project_hosting (project_id, stack_override, choice)
        values (${projectId}, ${json(override)}, ${choice})
        on conflict (project_id) do update set stack_override = excluded.stack_override, choice = excluded.choice,
          updated_at = now()`;
    },

    async updateExport(projectId, patch) {
      const values: Record<string, unknown> = {};

      for (const [key, value] of Object.entries(patch)) {
        const column = EXPORT_COLUMNS[key as keyof GithubExportSummary];

        if (column) {
          values[column] = value;
        }
      }

      if (Object.keys(values).length === 0) {
        return;
      }

      await sql`insert into project_hosting (project_id) values (${projectId}) on conflict do nothing`;
      await sql`
        update project_hosting set ${sql(values as Record<string, never>)}, updated_at = now()
        where project_id = ${projectId}`;
    },
  };
}

/** In-memory store for tests. */
export function memoryHostingStore(
  workspace: WorkspaceHostingRow = { stack: null, github: {}, choice: null },
  projects: Record<string, ProjectHostingRow> = {},
) {
  const store: HostingStore & { workspace: WorkspaceHostingRow; projects: Record<string, ProjectHostingRow> } = {
    workspace,
    projects,
    async loadWorkspace() {
      return { ...store.workspace };
    },
    async saveWorkspace(patch) {
      store.workspace = {
        stack: patch.stack === undefined ? store.workspace.stack : patch.stack,
        github: patch.github === undefined ? store.workspace.github : patch.github,
        choice: patch.choice === undefined ? (store.workspace.choice ?? null) : patch.choice,
      };
    },
    async loadProject(projectId) {
      return store.projects[projectId] ?? { override: {}, export: null, choice: null };
    },
    async loadProjects(projectIds) {
      return Object.fromEntries(
        projectIds.filter((id) => store.projects[id]).map((id) => [id, store.projects[id]] as const),
      );
    },
    async setOverride(projectId, override, choice = null) {
      store.projects[projectId] = { ...(await store.loadProject(projectId)), override, choice };
    },
    async updateExport(projectId, patch) {
      const current = await store.loadProject(projectId);

      const base: GithubExportSummary = current.export ?? {
        status: 'queued',
        where: '',
        repoUrl: null,
        commitUrl: null,
        branch: null,
        publishedAt: null,
        error: null,
      };
      store.projects[projectId] = { ...current, export: { ...base, ...patch } };
    },
  };

  return store;
}
