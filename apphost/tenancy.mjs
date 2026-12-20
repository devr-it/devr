import { AsyncLocalStorage } from 'node:async_hooks';

/*
 * Organizations on the app host and the worker (docs/organizations.md).
 *
 * The Studio's database fences every tenant table with forced row-level
 * security: a row is visible only when its org_id equals the connection's
 * `devr.org_id`, or on the system path (`devr.system = 'on'`). Here every
 * connection gets those settings as startup parameters, so they hold for every
 * query on it and can never leak to the next user of a pooled connection:
 *
 *   - one small pool per organization (devr.org_id = that organization),
 *   - one system pool, used only for the few lookups that must cross
 *     organizations (which organization owns this app, claiming jobs),
 *   - one pool with no organization, for anything outside a scope: it sees no
 *     tenant rows at all (fail closed).
 *
 * When the database has the devr_tenant role (created by the Studio's schema
 * setup), every pool also switches to it, so row-level security applies even
 * when DATABASE_URL logs in as a superuser.
 *
 * `tenancy.sql` behaves like a postgres.js client and forwards to the pool of
 * the organization the current request or job runs in (AsyncLocalStorage),
 * so the handlers keep writing sql`...` as before.
 */

export const TENANT_ROLE = 'devr_tenant';

/** The organization of rows from before organizations existed. */
export const DEFAULT_ORG_ID = 'default';

const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** True when connections can switch to the tenant role and it may read the Studio's tables. */
export async function tenantRoleUsable(sql) {
  try {
    const [row] = await sql`
      select case
        when exists (select 1 from pg_roles where rolname = ${TENANT_ROLE}) and to_regclass('studio_apps') is not null
        then pg_has_role(current_user, ${TENANT_ROLE}, 'MEMBER')
          and has_table_privilege(${TENANT_ROLE}, 'studio_apps', 'select')
        else false
      end as usable`;

    return row?.usable === true;
  } catch {
    return false;
  }
}

/** Whether a table has the org_id column yet (the Studio adds it; until then there is one organization). */
export async function hasOrgColumn(sql, table) {
  try {
    const [row] = await sql`
      select exists (
        select 1 from information_schema.columns
        where table_schema = current_schema() and table_name = ${table} and column_name = 'org_id'
      ) as present`;

    return row?.present === true;
  } catch {
    return false;
  }
}

/**
 * @param connect (connection) => postgres client; `connection` holds the startup parameters
 * @param options.role use the tenant role (see tenantRoleUsable)
 * @param options.maxOrgPools organizations with an open pool at once (least recently used close first)
 */
export function createTenancy(connect, { role = false, maxOrgPools = 16, name = 'devr-apphost' } = {}) {
  let enforced = role;

  const params = (orgId, system) => ({
    ...(enforced ? { role: TENANT_ROLE } : {}),
    'devr.org_id': orgId,
    'devr.system': system ? 'on' : 'off',
    application_name: system ? `${name}:system` : name,
  });

  let system = connect(params('', true));
  let none = connect(params('', false));
  const pools = new Map(); // orgId -> client, in least-recently-used order
  const storage = new AsyncLocalStorage();

  function poolFor(orgId) {
    if (!ORG_ID.test(String(orgId ?? ''))) {
      return none;
    }

    let pool = pools.get(orgId);

    if (pool) {
      pools.delete(orgId);
    } else {
      pool = connect(params(orgId, false));
    }

    pools.set(orgId, pool);

    while (pools.size > maxOrgPools) {
      const [oldest, old] = pools.entries().next().value;
      pools.delete(oldest);

      // Queries already running on it finish first.
      void old.end({ timeout: 30 }).catch(() => undefined);
    }

    return pool;
  }

  /** The pool for the work running now. */
  const current = () => {
    const scope = storage.getStore();

    return scope ? poolFor(scope.orgId) : none;
  };

  // Looks the client up on every use, so callers that keep a reference follow enforceRole().
  const forward = (pick) =>
    new Proxy(() => {}, {
      apply(_target, _this, args) {
        return pick()(...args);
      },
      get(_target, prop) {
        if (prop === 'end') {
          return end;
        }

        const client = pick();
        const value = client[prop];

        return typeof value === 'function' ? value.bind(client) : value;
      },
    });

  /** Opens every pool again as the tenant role; queries already running finish on the old ones. */
  function enforceRole() {
    if (enforced) {
      return;
    }

    const old = [system, none, ...pools.values()];

    enforced = true;
    system = connect(params('', true));
    none = connect(params('', false));
    pools.clear();

    for (const client of old) {
      void client.end({ timeout: 30 }).catch(() => undefined);
    }
  }

  async function end(options) {
    await Promise.allSettled([system, none, ...pools.values()].map((client) => client.end(options)));
    pools.clear();
  }

  return {
    sql: forward(current),
    system: forward(() => system),
    enforceRole,

    /** fn inside one organization (an invalid or missing id: inside none, so nothing is visible). */
    run(orgId, fn) {
      return storage.run({ orgId: orgId ?? null }, fn);
    },

    currentOrgId() {
      return storage.getStore()?.orgId ?? null;
    },

    end,
  };
}

/**
 * On a new install the Studio may create the tenant role after this process has
 * started. Keeps looking, and switches every connection to it once it is there.
 * Returns a function that stops looking.
 */
export function enforceRoleWhenReady(tenancy, { everyMs = 5000, log = console.log } = {}) {
  let timer;
  let stopped = false;

  const look = async () => {
    if (await tenantRoleUsable(tenancy.system)) {
      if (!stopped) {
        tenancy.enforceRole();
        log(`The ${TENANT_ROLE} role is ready: every connection now uses it.`);
      }

      return;
    }

    schedule();
  };

  const schedule = () => {
    if (!stopped) {
      timer = setTimeout(look, everyMs);
      timer.unref();
    }
  };

  schedule();

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/**
 * The same interface over one client, for tests and for databases from before
 * organizations (no org_id columns, no row-level security): scopes still nest
 * and report their organization, but every query goes to `client`.
 */
export function singleTenancy(client) {
  const storage = new AsyncLocalStorage();

  return {
    sql: client,
    system: client,
    run: (orgId, fn) => storage.run({ orgId: orgId ?? null }, fn),
    currentOrgId: () => storage.getStore()?.orgId ?? null,
    end: (options) => client.end(options),
  };
}

/**
 * The organization of an app, on the system path. Only the app's organization
 * id is read; null when the app is unknown. Before the Studio has added
 * org_id, every app belongs to the one organization there is.
 */
export async function orgOfApp(system, { slug, appId }) {
  try {
    const rows = slug
      ? await system`select org_id from studio_apps where slug = ${slug}`
      : await system`select org_id from studio_apps where id = ${appId}`;

    return rows[0]?.org_id ?? null;
  } catch (error) {
    // 42703: no org_id column yet; 42P01: no tables yet; 22P02: not a uuid.
    if (error?.code === '42703') {
      return DEFAULT_ORG_ID;
    }

    if (error?.code === '42P01' || error?.code === '22P02') {
      return null;
    }

    throw error;
  }
}
