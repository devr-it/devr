import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GLOBAL_TABLES, TENANT_ROLE, TENANT_TABLES } from './org-schema';
import { withSchemaOwner, withSql, type Sql } from './sql';
import { asSystem, inNoOrg, inOrg } from './tenant';

/*
 * Cross-organization isolation, proved table by table (docs/organizations.md).
 *
 * The table list comes from the database itself, so a table added without a
 * decision (tenant or global, in org-schema.ts) fails here, and so does a
 * tenant table without forced row-level security and the organization policy.
 *
 * Every tenant table then gets one row for organization A and one for
 * organization B, written generically (each required column gets a value of
 * its type, or the first value its CHECK constraint allows). Through the
 * Studio's own connections:
 *  - in A, every table shows A's row and nothing of B's, and B's rows can't be
 *    changed, deleted or written;
 *  - with no organization at all, every table shows nothing and takes nothing;
 *  - on the system path, both rows show.
 *
 * Runs only with TEST_DATABASE_URL pointing at a throwaway database.
 */

const url = process.env.TEST_DATABASE_URL;
const env = { DATABASE_URL: url, TEAM_SECRET_KEY: 'a'.repeat(64) };

const ORG_A = 'spec-org-a';
const ORG_B = 'spec-org-b';
const CLOUD_PRESENT = existsSync(fileURLToPath(new URL('../../../cloud/.server/pg-store.ts', import.meta.url)));

const tenantNames = TENANT_TABLES.map((table) => table.name);
const keyOf = (name: string) => TENANT_TABLES.find((table) => table.name === name)?.key ?? 'org_id';

const isCloudTable = (name: string) =>
  [...TENANT_TABLES, ...GLOBAL_TABLES].some((table) => table.name === name && table.what.startsWith('Devr Cloud:'));

interface Column {
  name: string;
  type: string;
  required: boolean;
}

/** The owner's own connection (superuser in tests), for seeding past foreign keys and triggers. */
function ownerConnection(): Sql {
  return postgres(url as string, { max: 1, onnotice: () => undefined }) as unknown as Sql;
}

/** A value of the column's type, as text for a cast; a CHECK's allowed values win. */
function valueFor(column: Column, checks: string[], seed: string): string {
  for (const check of checks) {
    const listed = new RegExp(`\\(\\(?${column.name}\\)? = ANY \\(ARRAY\\['([^']+)'`).exec(check);

    if (listed) {
      return listed[1];
    }

    const equal = new RegExp(`\\(${column.name} = (\\d+)\\)`).exec(check);

    if (equal) {
      return equal[1];
    }
  }

  const type = column.type;

  if (type.endsWith('[]')) {
    return '{}';
  }

  if (/^(integer|bigint|smallint)$/.test(type)) {
    return String(Math.floor(Math.random() * 1_000_000_000));
  }

  if (/^(numeric|real|double precision)/.test(type)) {
    return '0';
  }

  if (type === 'boolean') {
    return 'false';
  }

  if (/^(timestamp|date)/.test(type)) {
    return new Date().toISOString();
  }

  if (/^jsonb?$/.test(type)) {
    return '{}';
  }

  if (type === 'uuid') {
    return crypto.randomUUID();
  }

  if (type === 'bytea') {
    return '\\x00';
  }

  if (type === 'inet') {
    return '127.0.0.1';
  }

  if (type === 'interval') {
    return '1 second';
  }

  return `${seed}-${column.name}-${Math.random().toString(36).slice(2, 10)}`;
}

describe.skipIf(!url)('organizations are isolated in every table (Postgres)', () => {
  let tables: string[] = [];

  const failedSeeds: string[] = [];

  beforeAll(async () => {
    // The schema, organizations and tenant role; with the Cloud code present, its billing tables too.
    await withSchemaOwner(env, async () => undefined);

    if (CLOUD_PRESENT) {
      const store = '../../../cloud/.server/pg-store';

      const billing = (await import(/* @vite-ignore */ store)) as {
        withBillingSql: (env: unknown, fn: (sql: Sql) => Promise<unknown>) => Promise<unknown>;
      };
      await asSystem('migrations', () => billing.withBillingSql(env, async () => undefined));
    }

    const sql = ownerConnection();

    try {
      tables = (
        await sql<{ name: string }[]>`
          select tablename as name from pg_tables where schemaname = current_schema() order by tablename`
      ).map((row) => row.name);

      await sql`set session_replication_role = replica`;
      await sql`delete from organizations where id in (${ORG_A}, ${ORG_B})`;
      await sql`
        insert into organizations (id, slug, name)
        values (${ORG_A}, ${ORG_A}, 'Spec A'), (${ORG_B}, ${ORG_B}, 'Spec B')`;

      for (const table of tenantNames.filter((name) => name !== 'organizations' && tables.includes(name))) {
        await sql.unsafe(`delete from ${table} where org_id in ($1, $2)`, [ORG_A, ORG_B]);

        const columns = await sql<Column[]>`
          select a.attname as name, format_type(a.atttypid, a.atttypmod) as type,
                 a.attnotnull and not a.atthasdef and a.attidentity = '' as required
          from pg_attribute a
          where a.attrelid = ${table}::regclass and a.attnum > 0 and not a.attisdropped
          order by a.attnum`;
        const checks = (
          await sql<{ def: string }[]>`
            select pg_get_constraintdef(oid) as def from pg_constraint
            where conrelid = ${table}::regclass and contype = 'c'`
        ).map((row) => row.def);

        for (const org of [ORG_A, ORG_B]) {
          const filled = columns.filter((column) => column.name === 'org_id' || column.required);
          const values = filled.map((column) => (column.name === 'org_id' ? org : valueFor(column, checks, org)));
          const casts = filled.map((column, index) => `$${index + 1}::${column.type}`);

          try {
            await sql.unsafe(
              `insert into ${table} (${filled.map((column) => `"${column.name}"`).join(', ')}) values (${casts.join(', ')})`,
              values,
            );
          } catch (error) {
            failedSeeds.push(`${table}: ${(error as Error).message}`);
          }
        }
      }
    } finally {
      await sql.end({ timeout: 2 });
    }
  });

  afterAll(async () => {
    const sql = ownerConnection();

    try {
      await sql`set session_replication_role = replica`;

      for (const table of tenantNames.filter((name) => name !== 'organizations' && tables.includes(name))) {
        await sql.unsafe(`delete from ${table} where org_id in ($1, $2)`, [ORG_A, ORG_B]);
      }

      await sql`delete from organizations where id in (${ORG_A}, ${ORG_B})`;
    } finally {
      await sql.end({ timeout: 2 });
    }
  });

  it('knows every table: each is an organization’s, or global on purpose', () => {
    const known = new Set([...tenantNames, ...GLOBAL_TABLES.map((table) => table.name)]);
    const unknown = tables.filter((name) => !known.has(name));

    expect(unknown, 'tables with no tenancy decision in org-schema.ts').toEqual([]);

    const missing = [...known].filter((name) => !tables.includes(name) && !(isCloudTable(name) && !CLOUD_PRESENT));
    expect(missing, 'inventory tables the schema did not create').toEqual([]);
  });

  it('forces row-level security on every table, with only the expected policies', async () => {
    const sql = ownerConnection();

    try {
      const rows = await sql<{ name: string; enabled: boolean; forced: boolean; policies: string[] | null }[]>`
        select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
               (select array_agg(p.policyname::text order by p.policyname) from pg_policies p
                where p.schemaname = current_schema() and p.tablename = c.relname) as policies
        from pg_class c
        where c.relnamespace = current_schema()::regnamespace and c.relkind = 'r'`;

      for (const row of rows) {
        const global = GLOBAL_TABLES.find((table) => table.name === row.name);
        const expected = global?.readable ? ['devr_read_v1', 'devr_tenant_v1'] : ['devr_tenant_v1'];

        expect({ table: row.name, enabled: row.enabled, forced: row.forced, policies: row.policies }).toEqual({
          table: row.name,
          enabled: true,
          forced: true,
          policies: expected,
        });
      }

      // Every organization column is required: a row can never belong to nobody.
      const nullable = await sql<{ table: string }[]>`
        select table_name as table from information_schema.columns
        where table_schema = current_schema() and column_name = 'org_id' and is_nullable = 'YES'`;
      expect(nullable.map((row) => row.table).filter((name) => tenantNames.includes(name))).toEqual([]);

      // The Studio's role does not bypass row-level security.
      const [role] = await sql<{ bypass: boolean; superuser: boolean }[]>`
        select rolbypassrls as bypass, rolsuper as superuser from pg_roles where rolname = ${TENANT_ROLE}`;
      expect(role).toEqual({ bypass: false, superuser: false });
    } finally {
      await sql.end({ timeout: 2 });
    }
  });

  it('seeded a row for both organizations in every tenant table', () => {
    expect(failedSeeds).toEqual([]);
  });

  it('shows an organization only its own rows, in every tenant table', async () => {
    for (const [mine, theirs] of [
      [ORG_A, ORG_B],
      [ORG_B, ORG_A],
    ]) {
      const seen = await inOrg(mine, () =>
        withSql(env, async (sql) => {
          const out: Record<string, string[]> = {};

          for (const table of tenantNames.filter((name) => tables.includes(name))) {
            const key = keyOf(table);
            const rows = await sql.unsafe<{ org: string }[]>(`select distinct ${key} as org from ${table}`);
            out[table] = rows.map((row) => row.org);
          }

          return out;
        }),
      );

      for (const [table, orgs] of Object.entries(seen)) {
        expect({ table, orgs }).toEqual({ table, orgs: [mine] });
        expect(orgs).not.toContain(theirs);
      }
    }
  });

  it('never lets an organization change, delete or write another organization’s rows', async () => {
    const outcome = await inOrg(ORG_A, () =>
      withSql(env, async (sql) => {
        const out: Record<string, { updated: number; deleted: number; inserted: string; moved: string }> = {};

        for (const table of tenantNames.filter((name) => tables.includes(name))) {
          const key = keyOf(table);
          const updated = await sql.unsafe(`update ${table} set ${key} = ${key} where ${key} = $1`, [ORG_B]);
          const deleted = await sql.unsafe(`delete from ${table} where ${key} = $1`, [ORG_B]);

          // A copy of its own row, marked as B's, is refused by the policy's check.
          let inserted: string;

          try {
            await sql.unsafe(
              `insert into ${table} select * from jsonb_populate_record(null::${table},
                 (select to_jsonb(x) || jsonb_build_object('${key}', $1::text) from ${table} x where ${key} = $2 limit 1))`,
              [ORG_B, ORG_A],
            );
            inserted = 'allowed';
          } catch (error) {
            inserted = /row-level security/i.test((error as Error).message) ? 'refused' : (error as Error).message;
          }

          // Moving its own row into B is refused too (append-only tables refuse any change).
          let moved: string;

          try {
            await sql.unsafe(`update ${table} set ${key} = $1 where ${key} = $2`, [ORG_B, ORG_A]);
            moved = 'allowed';
          } catch (error) {
            moved = /row-level security|append-only/i.test((error as Error).message)
              ? 'refused'
              : (error as Error).message;
          }

          out[table] = { updated: updated.count, deleted: deleted.count, inserted, moved };
        }

        return out;
      }),
    );

    for (const [table, result] of Object.entries(outcome)) {
      expect({ table, ...result }).toEqual({ table, updated: 0, deleted: 0, inserted: 'refused', moved: 'refused' });
    }

    // B's rows are all still there.
    const counts = await asSystem('migrations', () =>
      withSql(env, async (sql) => {
        const out: Record<string, number> = {};

        for (const table of tenantNames.filter((name) => tables.includes(name))) {
          const [row] = await sql.unsafe<{ n: number }[]>(
            `select count(*)::int as n from ${table} where ${keyOf(table)} = $1`,
            [ORG_B],
          );
          out[table] = row.n;
        }

        return out;
      }),
    );

    for (const [table, count] of Object.entries(counts)) {
      expect({ table, count }).toEqual({ table, count: 1 });
    }
  });

  it('shows nothing and takes nothing without an organization (fails closed)', async () => {
    const seen = await inNoOrg(() =>
      withSql(env, async (sql) => {
        const out: Record<string, { rows: number; write: string }> = {};

        for (const table of tables) {
          const [row] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table}`);

          let write = 'refused';

          try {
            const changed = await sql.unsafe(`delete from ${table}`);
            write = changed.count === 0 ? 'refused' : `deleted ${changed.count}`;
          } catch {
            write = 'refused';
          }

          const readable = GLOBAL_TABLES.find((entry) => entry.name === table)?.readable;
          out[table] = { rows: readable ? 0 : row.n, write };
        }

        return out;
      }),
    );

    for (const [table, result] of Object.entries(seen)) {
      expect({ table, ...result }).toEqual({ table, rows: 0, write: 'refused' });
    }

    // Writing a new row without an organization fails too (no default organization to fall back on).
    await expect(
      inNoOrg(() =>
        withSql(env, (sql) => sql`insert into team_audit (actor_email, action) values ('nobody@example.test', 'x')`),
      ),
    ).rejects.toThrow();
  });

  it('sees every organization on the system path', async () => {
    const seen = await asSystem('migrations', () =>
      withSql(env, async (sql) => {
        const out: Record<string, string[]> = {};

        for (const table of tenantNames.filter((name) => tables.includes(name))) {
          const key = keyOf(table);

          const rows = await sql.unsafe<{ org: string }[]>(
            `select distinct ${key} as org from ${table} where ${key} in ($1, $2) order by 1`,
            [ORG_A, ORG_B],
          );
          out[table] = rows.map((row) => row.org);
        }

        return out;
      }),
    );

    for (const [table, orgs] of Object.entries(seen)) {
      expect({ table, orgs }).toEqual({ table, orgs: [ORG_A, ORG_B] });
    }
  });
});
