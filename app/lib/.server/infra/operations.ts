import type { Sql } from '../team/sql.ts';
import { InfraError } from './errors.ts';

/*
 * once(): each provisioning step happens at most once per project, even when
 * the worker crashes or a request times out halfway:
 *
 * 1. The intent is committed BEFORE the side effect.
 * 2. A step already marked done returns its saved result without calling the provider.
 * 3. A step left at "intent" has an unknown outcome (it may or may not have
 *    happened). It is never blindly retried: `recover` looks for the resource
 *    (by marker or name). If found, it is adopted and the step is done. If the
 *    step has no recovery, or recovery finds nothing it can prove, the step
 *    needs a person ("reconciliation required").
 *
 * A recovery may perform the step itself only when it has just proven the step
 * never happened (for example, settings that are still missing).
 *
 * One addition to the original: when the provider definitively refuses the
 * create call (the token is not allowed, the name is taken, the input is
 * invalid), nothing was created, so the intent is dropped. Fixing the cause
 * and trying again then starts the step cleanly instead of needing a person.
 * Timeouts and server errors are never treated as definitive.
 */

const DEFINITE_REFUSALS = new Set(['configuration', 'conflict', 'invalid', 'ownership', 'limit']);

export interface OperationRecord {
  status: 'intent' | 'done';
  result: unknown;
}

export interface OperationStore {
  /** Records the intent. False when a record for this step already exists. */
  insertIntent(scope: string, step: string): Promise<boolean>;
  get(scope: string, step: string): Promise<OperationRecord | null>;
  markDone(scope: string, step: string, result: string): Promise<void>;

  /** Drops the intent of a step the provider definitively refused. */
  forget(scope: string, step: string): Promise<void>;

  /** Forgets every step of a scope (after the resources are deleted). */
  clear(scope: string): Promise<void>;
}

export async function once(
  store: OperationStore,
  scope: string,
  step: string,
  create: () => Promise<string>,
  recover?: () => Promise<string | null>,
  options: { absentMeansNotCreated?: boolean } = {},
): Promise<string> {
  const inserted = await store.insertIntent(scope, step);

  if (!inserted) {
    const prior = await store.get(scope, step);

    if (prior?.status === 'done') {
      if (typeof prior.result !== 'string') {
        throw new InfraError(
          'reconciliation_required',
          'A setup step saved an unreadable result. An admin needs to look.',
        );
      }

      return prior.result;
    }

    const recovered = await recover?.();

    if (!recovered && recover && options.absentMeansNotCreated) {
      // The lookup is authoritative (by name or marker inside our own resources): nothing was made, so run it again.
      await store.forget(scope, step);

      return once(store, scope, step, create, recover);
    }

    if (!recovered) {
      throw new InfraError(
        'reconciliation_required',
        'A setup step was interrupted and Devr can’t tell whether it finished. An admin needs to check it before trying again.',
      );
    }

    await store.markDone(scope, step, recovered);

    return recovered;
  }

  let value: string;

  try {
    value = await create();
  } catch (error) {
    if (error instanceof InfraError && DEFINITE_REFUSALS.has(error.code)) {
      await store.forget(scope, step);
    }

    throw error;
  }

  await store.markDone(scope, step, value);

  return value;
}

/** The saved result of a finished step, or null. */
export async function doneResult(store: OperationStore, scope: string, step: string): Promise<string | null> {
  const record = await store.get(scope, step);

  return record?.status === 'done' && typeof record.result === 'string' ? record.result : null;
}

export function sqlOperationStore(sql: Sql): OperationStore {
  return {
    async insertIntent(scope, step) {
      const rows = await sql`
        insert into infra_operations (project_id, step, status) values (${scope}, ${step}, 'intent')
        on conflict do nothing returning step`;

      return rows.length > 0;
    },

    async get(scope, step) {
      const [row] = await sql<{ status: 'intent' | 'done'; result: unknown }[]>`
        select status, result from infra_operations where project_id = ${scope} and step = ${step}`;

      return row ? { status: row.status, result: row.result } : null;
    },

    async markDone(scope, step, result) {
      await sql`
        update infra_operations set status = 'done', result = ${sql.json(result)}, updated_at = now()
        where project_id = ${scope} and step = ${step}`;
    },

    async forget(scope, step) {
      await sql`delete from infra_operations where project_id = ${scope} and step = ${step} and status = 'intent'`;
    },

    async clear(scope) {
      await sql`delete from infra_operations where project_id = ${scope}`;
    },
  };
}

/** In-memory store for tests and dry runs. */
export function memoryOperationStore(): OperationStore & { records: Map<string, OperationRecord> } {
  const records = new Map<string, OperationRecord>();
  const key = (scope: string, step: string) => `${scope}\u0000${step}`;

  return {
    records,
    async insertIntent(scope, step) {
      if (records.has(key(scope, step))) {
        return false;
      }

      records.set(key(scope, step), { status: 'intent', result: null });

      return true;
    },
    async get(scope, step) {
      return records.get(key(scope, step)) ?? null;
    },
    async markDone(scope, step, result) {
      records.set(key(scope, step), { status: 'done', result });
    },
    async forget(scope, step) {
      if (records.get(key(scope, step))?.status === 'intent') {
        records.delete(key(scope, step));
      }
    },
    async clear(scope) {
      for (const name of [...records.keys()]) {
        if (name.startsWith(`${scope}\u0000`)) {
          records.delete(name);
        }
      }
    },
  };
}
