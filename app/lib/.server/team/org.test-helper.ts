import postgres from 'postgres';
import {
  afterAll as vitestAfterAll,
  afterEach as vitestAfterEach,
  beforeAll as vitestBeforeAll,
  beforeEach as vitestBeforeEach,
  it as vitestIt,
  type TestFunction,
} from 'vitest';
import { withSchemaOwner, type Sql, type TeamEnv } from './sql';
import { DEFAULT_ORG_ID, inOrg } from './tenant';

/*
 * Postgres specs (TEST_DATABASE_URL) and organizations (docs/organizations.md).
 *
 * The code under test runs scoped like a request: `it` and the hooks from here
 * run their bodies inside one organization (the original one, 'default'), so
 * every connection the code opens is fenced to it by row-level security.
 *
 * Specs prepare and inspect rows with `ownerSql`: the table owner's connection,
 * on the system path, whose new rows belong to that same organization. It can
 * empty tables (TRUNCATE ... CASCADE also empties organizations through its
 * owner column, so the organization row is put back after every call).
 */

type Hook = (fn: () => unknown, timeout?: number) => void;

const scoped =
  (hook: Hook, orgId: string) =>
  (fn: () => unknown, timeout?: number): void =>
    hook(() => inOrg(orgId, fn) as never, timeout);

export function orgHooks(orgId = DEFAULT_ORG_ID) {
  return {
    it: (name: string, fn: TestFunction, timeout?: number) =>
      vitestIt(
        name,
        (context) => inOrg(orgId, () => (fn as (ctx: typeof context) => unknown)(context)) as never,
        timeout,
      ),
    beforeAll: scoped(vitestBeforeAll as Hook, orgId),
    beforeEach: scoped(vitestBeforeEach as Hook, orgId),
    afterAll: scoped(vitestAfterAll as Hook, orgId),
    afterEach: scoped(vitestAfterEach as Hook, orgId),
  };
}

export const { it, beforeAll, beforeEach, afterAll, afterEach } = orgHooks();

/** The owner's connection for preparing a spec's rows (system path; new rows default to orgId). */
export async function ownerSql<T>(env: TeamEnv, fn: (sql: Sql) => Promise<T>, orgId = DEFAULT_ORG_ID): Promise<T> {
  // Creates the schema, the organizations and the tenant role first.
  await withSchemaOwner(env, async () => undefined);

  const sql = postgres(env.DATABASE_URL as string, {
    max: 1,
    onnotice: () => undefined,
    connection: { 'devr.org_id': orgId, 'devr.system': 'on', application_name: 'devr-spec' },
  }) as unknown as Sql;

  const restoreOrg = () => sql`
    insert into organizations (id, slug, name) values (${DEFAULT_ORG_ID}, ${DEFAULT_ORG_ID}, 'Test team')
    on conflict (id) do nothing`;

  // A TRUNCATE is followed by putting the organization back, before the spec's next statement.
  const wrapped = new Proxy(sql, {
    apply(target, thisArg, args: [TemplateStringsArray, ...unknown[]]) {
      const [strings] = args;
      const query = Reflect.apply(target, thisArg, args);

      if (Array.isArray(strings?.raw) && /^\s*truncate\b/i.test(strings[0])) {
        return Promise.resolve(query).then(async (result: unknown) => {
          await restoreOrg();
          return result;
        });
      }

      return query;
    },
  });

  try {
    const result = await fn(wrapped);
    await restoreOrg();

    return result;
  } finally {
    await sql.end({ timeout: 2 }).catch(() => undefined);
  }
}
