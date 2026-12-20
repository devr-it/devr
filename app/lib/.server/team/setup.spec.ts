import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * createFirstAdmin against an in-memory stand-in for Postgres. The stand-in
 * honours the advisory lock (one transaction at a time), which is what makes
 * the real thing race-safe.
 */

interface FakeUser {
  id: string;
  email: string;
  role: string;
}

const db = vi.hoisted(() => ({ users: [] as FakeUser[], audit: [] as string[], sessions: 0 }));

vi.mock('./sql', async (importOriginal) => {
  const original = await importOriginal<typeof import('./sql')>();

  let lock: Promise<void> = Promise.resolve();

  const run = async (text: string, values: unknown[]): Promise<unknown[]> => {
    if (text.includes('pg_advisory_xact_lock')) {
      return [];
    }

    if (text.includes("from team_users where role in ('owner', 'admin')")) {
      // Yield, so a concurrent caller gets the chance to interleave if nothing serializes it.
      await new Promise((resolve) => setTimeout(resolve, 5));
      return [{ exists: db.users.some((user) => user.role === 'admin' || user.role === 'owner') }];
    }

    if (text.includes('insert into team_users')) {
      const [, email, , , role] = values as string[];

      if (db.users.some((user) => user.email === email)) {
        return [];
      }

      const id = `u${db.users.length + 1}`;
      db.users.push({ id, email, role: role ?? (text.includes("'owner'") ? 'owner' : 'admin') });

      return [{ id }];
    }

    if (text.includes('insert into team_audit')) {
      db.audit.push(String(values[2]));
      return [];
    }

    if (text.includes('insert into team_sessions')) {
      db.sessions++;
    }

    return [];
  };

  const makeSql = () => {
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => run(strings.join('?'), values);

    sql.json = (value: unknown) => value;

    sql.begin = async (fn: (tx: typeof sql) => Promise<unknown>) => {
      // pg_advisory_xact_lock: transactions that take it run one after another.
      const previous = lock;

      let release!: () => void;
      lock = new Promise<void>((resolve) => (release = resolve));
      await previous;

      try {
        return await fn(sql);
      } finally {
        release();
      }
    };

    return sql;
  };

  const withSql = async (_env: unknown, fn: (sql: unknown) => Promise<unknown>) => fn(makeSql());

  return {
    ...original,
    withSql,
    withSystem: (env: unknown, _reason: string, fn: (sql: unknown) => Promise<unknown>) => withSql(env, fn),
  };
});

const { createFirstAdmin } = await import('./auth');

const env = { DATABASE_URL: 'postgres://example/db' };
const input = (email: string) => ({ name: 'Mona', email, password: 'a-long-enough-password' });

describe('first admin from setup', () => {
  beforeEach(() => {
    db.users = [];
    db.audit = [];
    db.sessions = 0;
  });

  it('makes the first person the owner, signs them in and records it', async () => {
    const result = await createFirstAdmin(env, input('Mona@Example.com'));

    expect(result.ok).toBe(true);
    expect(db.users).toEqual([{ id: 'u1', email: 'mona@example.com', role: 'owner' }]);
    expect(db.sessions).toBe(1);
    expect(db.audit).toContain('setup.admin');
  });

  it('is closed for good once an admin exists', async () => {
    db.users.push({ id: 'u0', email: 'owner@example.com', role: 'admin' });

    const result = await createFirstAdmin(env, input('attacker@example.com'));

    expect(result).toMatchObject({ ok: false, closed: true });
    expect(db.users).toHaveLength(1);
  });

  it('lets only one of two simultaneous submissions become owner', async () => {
    const results = await Promise.all([
      createFirstAdmin(env, input('first@example.com')),
      createFirstAdmin(env, input('second@example.com')),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(db.users.filter((user) => user.role === 'owner')).toHaveLength(1);
  });

  it('checks the form before touching the database', async () => {
    expect(
      await createFirstAdmin(env, { name: '', email: 'a@b.co', password: 'a-long-enough-password' }),
    ).toMatchObject({ ok: false });
    expect(await createFirstAdmin(env, { name: 'A', email: 'nope', password: 'a-long-enough-password' })).toMatchObject(
      { ok: false },
    );
    expect(await createFirstAdmin(env, { name: 'A', email: 'a@b.co', password: 'short' })).toMatchObject({ ok: false });
    expect(db.users).toHaveLength(0);
  });

  it('requires SETUP_CODE when the server sets one', async () => {
    const guarded = { ...env, SETUP_CODE: 'harbor-42' };

    expect(await createFirstAdmin(guarded, { ...input('a@b.co'), setupCode: 'wrong' })).toMatchObject({ ok: false });
    expect(db.users).toHaveLength(0);
    expect((await createFirstAdmin(guarded, { ...input('a@b.co'), setupCode: 'harbor-42' })).ok).toBe(true);
  });
});
