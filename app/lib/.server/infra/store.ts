import type { Sql } from '../team/sql.ts';
import { enqueueJob, type EnqueueInput } from './jobs.ts';

/*
 * The project_infra row of an app, plus the few reads the provisioner needs
 * (the project's latest files, the request behind a build turn). Kept behind
 * an interface so provisioning can be tested without a database.
 */

export type InfraStatus = 'queued' | 'provisioning' | 'live' | 'needs_attention' | 'archived' | 'deleted';

export type InfraStage = 'repo' | 'database' | 'deploying' | 'live';

export type DatabaseKind = 'postgres' | 'mysql' | 'mongo' | 'redis' | 'none';

export interface CustomDomainEntry {
  domain: string;
  records: { type: string; host: string; value: string; status: string }[];
  addedAt: string;
}

export interface InfraRow {
  projectId: string;
  slug: string;
  status: InfraStatus;
  stage: InfraStage;
  dbKind: DatabaseKind;
  repoOwner: string | null;
  repoName: string | null;
  repoUrl: string | null;
  railwayProjectId: string | null;
  railwayProdEnvId: string | null;
  railwayDevEnvId: string | null;
  railwayAppServiceId: string | null;
  railwayDbServiceId: string | null;
  devUrl: string | null;
  liveUrl: string | null;
  customDomains: CustomDomainEntry[];
  devSha: string | null;
  liveSha: string | null;
  deployStatus: string | null;
  lastError: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  liveAt: string | null;
  archivedAt: string | null;
  deleteAfter: string | null;

  /** Its servers are stopped for now; the app is not archived. */
  pausedAt: string | null;

  /** Migrations (drizzle/*.sql names) already sent to the live database; null when never recorded. */
  appliedMigrations: string[] | null;
}

export type InfraPatch = Partial<Omit<InfraRow, 'projectId' | 'createdAt' | 'updatedAt'>>;

const COLUMNS: Record<keyof InfraPatch, string> = {
  slug: 'slug',
  status: 'status',
  stage: 'stage',
  dbKind: 'db_kind',
  repoOwner: 'repo_owner',
  repoName: 'repo_name',
  repoUrl: 'repo_url',
  railwayProjectId: 'railway_project_id',
  railwayProdEnvId: 'railway_prod_env_id',
  railwayDevEnvId: 'railway_dev_env_id',
  railwayAppServiceId: 'railway_app_service_id',
  railwayDbServiceId: 'railway_db_service_id',
  devUrl: 'dev_url',
  liveUrl: 'live_url',
  customDomains: 'custom_domains',
  devSha: 'dev_sha',
  liveSha: 'live_sha',
  deployStatus: 'deploy_status',
  lastError: 'last_error',
  createdBy: 'created_by',
  liveAt: 'live_at',
  archivedAt: 'archived_at',
  deleteAfter: 'delete_after',
  pausedAt: 'paused_at',
  appliedMigrations: 'applied_migrations',
};

const JSON_COLUMNS = new Set<keyof InfraPatch>(['customDomains', 'appliedMigrations']);

export interface InfraStore {
  load(projectId: string): Promise<InfraRow | null>;
  update(projectId: string, patch: InfraPatch): Promise<void>;

  /** The project's latest saved files (the Studio's snapshot). */
  snapshot(projectId: string): Promise<unknown>;

  /** The person's request that led to this build turn, for the commit message. */
  requestText(projectId: string, messageId: string | null): Promise<string | null>;
  enqueue(input: EnqueueInput): Promise<string>;
}

function iso(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  return value instanceof Date ? value.toISOString() : String(value);
}

export function rowToInfra(row: Record<string, unknown>): InfraRow {
  const text = (key: string) => (typeof row[key] === 'string' ? (row[key] as string) : null);

  return {
    projectId: String(row.project_id),
    slug: String(row.slug),
    status: row.status as InfraStatus,
    stage: row.stage as InfraStage,
    dbKind: row.db_kind as DatabaseKind,
    repoOwner: text('repo_owner'),
    repoName: text('repo_name'),
    repoUrl: text('repo_url'),
    railwayProjectId: text('railway_project_id'),
    railwayProdEnvId: text('railway_prod_env_id'),
    railwayDevEnvId: text('railway_dev_env_id'),
    railwayAppServiceId: text('railway_app_service_id'),
    railwayDbServiceId: text('railway_db_service_id'),
    devUrl: text('dev_url'),
    liveUrl: text('live_url'),
    customDomains: Array.isArray(row.custom_domains) ? (row.custom_domains as CustomDomainEntry[]) : [],
    devSha: text('dev_sha'),
    liveSha: text('live_sha'),
    deployStatus: text('deploy_status'),
    lastError: text('last_error'),
    createdBy: text('created_by'),
    createdAt: iso(row.created_at) ?? '',
    updatedAt: iso(row.updated_at) ?? '',
    liveAt: iso(row.live_at),
    archivedAt: iso(row.archived_at),
    deleteAfter: iso(row.delete_after),
    pausedAt: iso(row.paused_at),
    appliedMigrations: Array.isArray(row.applied_migrations)
      ? (row.applied_migrations as unknown[]).filter((item): item is string => typeof item === 'string')
      : null,
  };
}

/** Plain text of a stored chat message (AI SDK parts or a content string). */
export function messageText(message: unknown): string {
  const value = message as { content?: unknown; parts?: unknown } | null;

  if (!value) {
    return '';
  }

  if (Array.isArray(value.parts)) {
    return value.parts
      .map((part) =>
        (part as { type?: string }).type === 'text' ? String((part as { text?: unknown }).text ?? '') : '',
      )
      .join('\n');
  }

  return typeof value.content === 'string' ? value.content : '';
}

/** "Add a dark mode switch" from a raw request: no model tags, markup or long tails. */
export function commitMessageFrom(request: string | null, fallback = 'Update from Devr'): string {
  if (!request) {
    return fallback;
  }

  const line = request
    .split('\n')
    .map((item) =>
      item
        .replace(/^\[(Model|Provider|Template|Design|Skill)[^\]]*\]\s*/gi, '')
        .replace(/<[^>]{1,200}>/g, '')
        .trim(),
    )
    .find((item) => item.length > 0);

  if (!line) {
    return fallback;
  }

  const clean = line.replace(/\s+/g, ' ');
  const short = clean.length > 72 ? `${clean.slice(0, 71).trimEnd()}…` : clean;

  return short.charAt(0).toUpperCase() + short.slice(1);
}

export function sqlInfraStore(sql: Sql): InfraStore {
  return {
    async load(projectId) {
      const [row] = await sql<Record<string, unknown>[]>`select * from project_infra where project_id = ${projectId}`;

      return row ? rowToInfra(row) : null;
    },

    async update(projectId, patch) {
      const values: Record<string, unknown> = {};

      for (const [key, value] of Object.entries(patch)) {
        const column = COLUMNS[key as keyof InfraPatch];

        if (column) {
          values[column] =
            JSON_COLUMNS.has(key as keyof InfraPatch) && value !== null
              ? sql.json(value as Parameters<Sql['json']>[0])
              : value;
        }
      }

      if (Object.keys(values).length === 0) {
        return;
      }

      await sql`update project_infra set ${sql(values as Record<string, never>)}, updated_at = now() where project_id = ${projectId}`;
    },

    async snapshot(projectId) {
      const [row] = await sql<{ snapshot: unknown }[]>`
        select snapshot from team_project_snapshots where chat_id = ${projectId} and message_id = ''`;

      return row?.snapshot ?? null;
    },

    async requestText(projectId, messageId) {
      const [row] = await sql<{ message: unknown }[]>`
        with items as (
          select t.value as message, t.ord
          from team_projects p, jsonb_array_elements(p.messages) with ordinality as t(value, ord)
          where p.id = ${projectId}
        )
        select message from items
        where message->>'role' = 'user'
          and ord < coalesce((select ord from items where message->>'id' = ${messageId ?? ''} limit 1), 2147483647)
        order by ord desc limit 1`;

      return row ? messageText(row.message) : null;
    },

    enqueue: (input) => enqueueJob(sql, input),
  };
}

/** In-memory store for tests. */
export function memoryInfraStore(initial: InfraRow[] = [], snapshots: Record<string, unknown> = {}) {
  const rows = new Map(initial.map((row) => [row.projectId, { ...row }]));
  const enqueued: EnqueueInput[] = [];

  const store: InfraStore & {
    rows: Map<string, InfraRow>;
    enqueued: EnqueueInput[];
    snapshots: Record<string, unknown>;
  } = {
    rows,
    enqueued,
    snapshots,
    async load(projectId) {
      const row = rows.get(projectId);
      return row ? { ...row } : null;
    },
    async update(projectId, patch) {
      const row = rows.get(projectId);

      if (row) {
        rows.set(projectId, { ...row, ...patch, updatedAt: new Date().toISOString() });
      }
    },
    async snapshot(projectId) {
      return snapshots[projectId] ?? null;
    },
    async requestText() {
      return 'add a dark mode switch';
    },
    async enqueue(input) {
      enqueued.push(input);
      return String(enqueued.length);
    },
  };

  return store;
}

export function newInfraRow(projectId: string, slug: string, patch: InfraPatch = {}): InfraRow {
  const now = new Date().toISOString();

  return {
    projectId,
    slug,
    status: 'queued',
    stage: 'repo',
    dbKind: 'postgres',
    repoOwner: null,
    repoName: null,
    repoUrl: null,
    railwayProjectId: null,
    railwayProdEnvId: null,
    railwayDevEnvId: null,
    railwayAppServiceId: null,
    railwayDbServiceId: null,
    devUrl: null,
    liveUrl: null,
    customDomains: [],
    devSha: null,
    liveSha: null,
    deployStatus: null,
    lastError: null,
    createdBy: null,
    createdAt: now,
    updatedAt: now,
    liveAt: null,
    archivedAt: null,
    deleteAfter: null,
    pausedAt: null,
    appliedMigrations: null,
    ...patch,
  };
}
