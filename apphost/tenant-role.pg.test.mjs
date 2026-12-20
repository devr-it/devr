import assert from 'node:assert/strict';
import { test } from 'node:test';
import postgres from 'postgres';
import { createTenancy, enforceRoleWhenReady, TENANT_ROLE } from './tenancy.mjs';

/*
 * A new install: the app host or worker starts before the Studio has created the
 * tenant role. Once it exists, every connection must switch to it without a
 * restart, including clients that callers kept a reference to.
 * Runs only with TEST_DATABASE_URL pointing at a throwaway database whose login may create roles.
 */

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'set TEST_DATABASE_URL to run the tenant role test';

test('connections move to the tenant role once the Studio has created it', { skip }, async () => {
  const owner = postgres(url, { max: 1, onnotice: () => undefined });
  const schema = 'tenant_role_test';

  await owner.unsafe(`drop schema if exists ${schema} cascade; create schema ${schema}`);

  const tenancy = createTenancy((connection) =>
    postgres(url, { max: 2, onnotice: () => undefined, connection: { ...connection, search_path: schema } }),
  );

  const { system, sql } = tenancy;
  const who = async (client) => (await client`select current_user as name`)[0].name;
  const login = await who(system);
  const lines = [];
  const stop = enforceRoleWhenReady(tenancy, { everyMs: 20, log: (line) => lines.push(line) });

  try {
    assert.notEqual(login, TENANT_ROLE);
    assert.equal(await tenancy.run('acme', () => who(sql)), login);

    // Still running when the switch happens: it must finish, not fail.
    const slow = system`select pg_sleep(0.5), 'done' as result`.then((rows) => rows[0].result);

    await owner.unsafe(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = '${TENANT_ROLE}') then
          create role ${TENANT_ROLE} nologin;
        end if;
        execute format('grant ${TENANT_ROLE} to %I', current_user);
      end $$;
      create table ${schema}.studio_apps (org_id text not null);
      insert into ${schema}.studio_apps values ('acme'), ('globex');
      alter table ${schema}.studio_apps enable row level security;
      alter table ${schema}.studio_apps force row level security;
      create policy own on ${schema}.studio_apps using (
        org_id = current_setting('devr.org_id', true) or current_setting('devr.system', true) = 'on');
      grant usage on schema ${schema} to ${TENANT_ROLE};
      grant select on ${schema}.studio_apps to ${TENANT_ROLE};
    `);

    for (let tries = 0; tries < 200 && !lines.length; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    assert.equal(lines.length, 1);
    assert.equal(await slow, 'done');
    assert.equal(await who(system), TENANT_ROLE);
    assert.equal(await who(sql), TENANT_ROLE);

    const seen = (org) =>
      tenancy.run(org, async () => (await sql`select org_id from studio_apps`).map((r) => r.org_id));

    assert.deepEqual(await seen('acme'), ['acme']);
    assert.deepEqual(await seen(null), []);
    assert.equal((await system`select org_id from studio_apps`).length, 2);
  } finally {
    stop();
    await tenancy.end({ timeout: 2 });
    await owner.unsafe(`drop schema if exists ${schema} cascade`);
    await owner.end({ timeout: 2 });
  }
});
