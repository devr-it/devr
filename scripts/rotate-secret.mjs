#!/usr/bin/env node
/*
 * Re-encrypts every secret Devr keeps in Postgres with a new TEAM_SECRET_KEY.
 *
 *   DATABASE_URL=postgres://...            \
 *   TEAM_SECRET_KEY_PREVIOUS=<old key>     \
 *   TEAM_SECRET_KEY=<new key>              \
 *   node scripts/rotate-secret.mjs --dry-run
 *
 * Then the same without --dry-run. It uses the same variables the services
 * read during a rotation, so it can run with the Studio's environment. Rows
 * already sealed with the new key are left alone, so running it twice is safe.
 * Everything is written in one transaction: if any row cannot be opened with
 * either key, nothing is written (unless --skip-unreadable is given; those rows
 * then stay as they are and are listed). The full procedure is in TEAM_MODE.md.
 *
 * Needs Node 22.18+ or 23.6+ (it loads app/lib/.server/team/secrets.ts directly).
 */
import { pathToFileURL } from 'node:url';
import { decryptSecret, encryptSecret } from '../app/lib/.server/team/secrets.ts';

/** Every table that holds sealed values: how to find each row and the context it was sealed with. */
export const SEALED_TABLES = [
  {
    table: 'workspace_settings',
    column: 'value_encrypted',
    key: ['name'],
    context: (row) => `workspace:${row.name}`,
  },
  {
    table: 'workspace_connectors',
    column: 'config_encrypted',
    key: ['id'],
    context: () => 'workspace-connectors',
  },
  {
    table: 'team_project_secrets',
    column: 'sealed',
    key: ['project_id', 'env', 'name'],
    context: (row) => `project-secret:${row.project_id}:${row.env}:${row.name}`,
  },
];

const MIN_KEY_LENGTH = 32;

/**
 * Decides, for each row, what to write. Pure apart from crypto, so it is unit tested.
 * rows: [{ table, keyValues, sealed, context }]
 * Returns { updates: [{ ...row, next }], current: [...], unreadable: [...] }.
 */
export async function planRotation(rows, { oldKey, newKey }) {
  if (!newKey || newKey.length < MIN_KEY_LENGTH || !oldKey || oldKey.length < MIN_KEY_LENGTH) {
    throw new Error(`Both keys must be at least ${MIN_KEY_LENGTH} characters.`);
  }

  if (oldKey === newKey) {
    throw new Error('The new key is the same as the old one.');
  }

  const oldEnv = { TEAM_SECRET_KEY: oldKey };
  const newEnv = { TEAM_SECRET_KEY: newKey };
  const plan = { updates: [], current: [], unreadable: [] };

  for (const row of rows) {
    try {
      await decryptSecret(newEnv, row.sealed, row.context);
      plan.current.push(row);
      continue;
    } catch {
      // Not sealed with the new key yet.
    }

    let plaintext;

    try {
      plaintext = await decryptSecret(oldEnv, row.sealed, row.context);
    } catch {
      plan.unreadable.push(row);
      continue;
    }

    plan.updates.push({ ...row, next: await encryptSecret(newEnv, plaintext, row.context) });
  }

  return plan;
}

function describe(row) {
  return `${row.table} (${Object.entries(row.keyValues)
    .map(([name, value]) => `${name}=${value}`)
    .join(', ')})`;
}

async function readRows(sql) {
  const rows = [];

  for (const spec of SEALED_TABLES) {
    let found;

    try {
      found = await sql`select ${sql([...spec.key, spec.column])} from ${sql(spec.table)}`;
    } catch (error) {
      if (error?.code === '42P01') {
        continue; // That feature was never used on this workspace.
      }

      throw error;
    }

    for (const record of found) {
      const keyValues = Object.fromEntries(spec.key.map((name) => [name, record[name]]));
      rows.push({
        table: spec.table,
        column: spec.column,
        keyValues,
        sealed: record[spec.column],
        context: spec.context(record),
      });
    }
  }

  return rows;
}

async function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const skipUnreadable = argv.includes('--skip-unreadable');
  const { DATABASE_URL, TEAM_SECRET_KEY, TEAM_SECRET_KEY_PREVIOUS } = process.env;

  if (argv.includes('--help') || !DATABASE_URL || !TEAM_SECRET_KEY || !TEAM_SECRET_KEY_PREVIOUS) {
    console.log(
      'Usage: DATABASE_URL=… TEAM_SECRET_KEY_PREVIOUS=<old> TEAM_SECRET_KEY=<new> node scripts/rotate-secret.mjs [--dry-run] [--skip-unreadable]',
    );
    return argv.includes('--help') ? 0 : 2;
  }

  const { default: postgres } = await import('postgres');
  const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });

  try {
    return await sql.begin(async (tx) => {
      const rows = await readRows(tx);
      const plan = await planRotation(rows, { oldKey: TEAM_SECRET_KEY_PREVIOUS, newKey: TEAM_SECRET_KEY });

      console.log(
        `${rows.length} sealed value(s): ${plan.updates.length} to re-encrypt, ${plan.current.length} already on the new key, ${plan.unreadable.length} unreadable.`,
      );

      for (const row of plan.unreadable) {
        console.log(`  unreadable with either key: ${describe(row)}`);
      }

      if (plan.unreadable.length && !skipUnreadable) {
        console.log('Nothing was changed. Fix the keys, or pass --skip-unreadable to leave those rows as they are.');
        return 1;
      }

      if (dryRun) {
        console.log('Dry run: nothing was changed.');
        return 0;
      }

      for (const row of plan.updates) {
        const spec = SEALED_TABLES.find((table) => table.table === row.table);
        const where = spec.key.map((name) => tx`${tx(name)} = ${row.keyValues[name]}`);
        const condition = where.reduce((acc, part) => tx`${acc} and ${part}`);

        await tx`update ${tx(row.table)} set ${tx(row.column)} = ${row.next} where ${condition} and ${tx(row.column)} = ${row.sealed}`;
      }

      console.log(
        `Re-encrypted ${plan.updates.length} value(s). Now remove TEAM_SECRET_KEY_PREVIOUS from every service.`,
      );
      return 0;
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`Rotation failed, nothing was changed: ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    },
  );
}
