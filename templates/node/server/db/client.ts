import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema';

/*
 * Postgres everywhere. With DATABASE_URL (production, Railway) this connects to
 * that database. Without it (browser preview, local development) it runs
 * PGlite: real Postgres compiled to WebAssembly, so the same schema, SQL and
 * migrations work in both places.
 */

export type Database = NodePgDatabase<typeof schema>;

const migrationsFolder = resolve(process.cwd(), 'drizzle');

async function connect(): Promise<{ db: Database; kind: 'postgres' | 'pglite' }> {
  const url = process.env.DATABASE_URL;

  if (url) {
    const pool = new pg.Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_SIZE ?? 10) });
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder });

    return { db, kind: 'postgres' };
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle: drizzlePglite } = await import('drizzle-orm/pglite');
  const { migrate: migratePglite } = await import('drizzle-orm/pglite/migrator');

  // node_modules is never committed or shown in the editor, so the local database stays out of the way.
  const client = new PGlite(process.env.PGLITE_DIR ?? resolve(process.cwd(), 'node_modules/.pglite'));
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder });

  // Same query builder API as node-postgres; typed as one so the app code has a single Database type.
  return { db: db as unknown as Database, kind: 'pglite' };
}

const connection = await connect();

export const db = connection.db;
export const databaseKind = connection.kind;
