# Organizations and tenant isolation

Every row of customer data in Devr belongs to exactly one **organization**. People see and change only their own organization's data. Postgres enforces this with row-level security on every table, so a forgotten `where` clause cannot leak another organization's rows.

**On your own server there is one organization**, `default`, and nothing to set up. First-run setup (`/setup`) creates its owner, and invitations add people. The rest of this page is for people who work on Devr's code or want to know how the data is kept apart.

The hosted Devr Cloud runs the same code with one organization per customer, so every rule below holds with one organization or thousands.

## The model

| Table           | Columns                                                         |
| --------------- | --------------------------------------------------------------- |
| `organizations` | `id`, `slug` (unique), `name`, `owner_id` → `team_users`, `created_at` |
| `org_members`   | `org_id`, `user_id`, `role` (`owner` / `admin` / `member`), `created_at` |

A person belongs to one organization for now. The unique index `org_members_one_org (user_id)` enforces this, and dropping it is all that allowing several would need. `team_users.org_id` is the person's organization. A trigger (`devr_sync_org_member`) keeps `org_members` in step with `team_users`. Each organization has at most one owner (`team_users_one_owner_per_org`).

Someone who already has an account can't accept another organization's invitation with the same email. The inviter is not told that the address has an account. The invited person sees it on the invitation page once signed in, and can let the team know (`team_invites.other_team_at`), so it can invite a different address. Nothing about their account or organization changes.

New organizations are named after their owner ("Sara's team"). The owner can rename it on the Team page (**Team name**). The change is recorded in the activity log as "Renamed the team".

## How isolation works

1. **Every tenant table has `org_id text not null`** with an index (`<table>_org_idx`). Its default is the connection's organization, `nullif(current_setting('devr.org_id', true), '')`. Inserts therefore take the right organization without naming it. With no organization set, the insert fails (`not null`).
2. **Row-level security is enabled and forced** on every table, with one policy (`devr_tenant_v1`) for reads and writes:

   ```sql
   (org_id = current_setting('devr.org_id', true)) or (current_setting('devr.system', true) = 'on')
   ```

   Global tables (below) have only the system half. Two of them are also readable by everyone (`devr_read_v1`, `for select using (true)`).
3. **Every Studio connection runs as the role `devr_tenant`.** The role is `NOLOGIN` and does not bypass RLS. It is granted to the login role, and each connection switches to it with the startup parameter `role`. This matters because a superuser or table owner would otherwise skip RLS, even forced RLS. The migration creates the role when it can (it needs `CREATEROLE`). If RLS cannot be enforced, your server logs an error and keeps working.
4. **The organization comes from the request.** `workers/app.ts` resolves the signed-in person first (on the system path, `auth.session`). It then runs the whole request inside `inOrg(user.orgId)` (`app/lib/.server/team/tenant.ts`, an `AsyncLocalStorage`). `withSql` opens each connection with `devr.org_id` set to that organization, and `devr.system` off. A request without a signed-in person has **no organization**: every tenant table reads as empty and refuses writes (fail closed).
5. **Published apps** (`apphost/`) find the app's organization from its host name or slug on the system path. They serve the app on a connection pool fenced to that organization (`apphost/tenancy.mjs`, one small pool per organization, least recently used ones closed). **Background jobs** (`worker/`) claim jobs on the system path. Each job then runs in its own organization (`devr_jobs.org_id`).
6. **Caches are per organization**: workspace keys, connectors, MCP servers, the conversation-context cache and the error log buffer.

Helpers (`app/lib/.server/team/sql.ts`):

| Helper                          | Use                                                                    |
| ------------------------------- | ---------------------------------------------------------------------- |
| `withSql(env, fn)`              | Normal request work, in the request's organization.                    |
| `withOrg(env, orgId, fn)`       | Work in a named organization (an app's, a job's, a new signup's).      |
| `withSystem(env, reason, fn)`   | The audited system path, across organizations. Only for the reasons below. |
| `withSchemaOwner(env, fn)`      | Schema changes at startup. Tests use it to empty tables.               |

## Where the system path is used

The system path sets `devr.system = 'on'`. Every use names a reason from `SYSTEM_REASONS` in `tenant.ts`, and the connection's `application_name` shows it (`devr-system:<reason>`). `app/lib/.server/team/system-path.spec.ts` reads the source and fails if a use is missing from this table or names an unknown reason.

| File | Reason | What it does |
| --- | --- | --- |
| `app/lib/.server/team/auth.ts` | `auth.session` | Finds the signed-in person (and their organization) from the session cookie. |
| `app/lib/.server/team/auth.ts` | `auth.login` | Email and password sign-in, its throttle and audit. The person isn't known yet. |
| `app/lib/.server/team/auth.ts` | `auth.invite` | Reads and accepts an invitation, or notes on it that the invited person's account is in another organization. The invitation names its organization. |
| `app/lib/.server/team/auth.ts` | `auth.reset` | Opens and redeems a password reset link. |
| `app/lib/.server/team/auth.ts` | `auth.setup` | First-run setup: creates the first owner, in `default`. |
| `app/lib/.server/team/forgot-password.ts` | `auth.reset` | "Forgot password?" requests and their limits. |
| `app/lib/.server/team/workspace-keys.ts` | `auth.setup` | "Does this server have an owner yet?" for first-run setup. |
| `app/lib/.server/team/oauth-signin.ts` | `auth.oauth` | Continue with Google / GitHub: matches the provider account to a person, joins an invitation, or (hosted signup) creates the organization. Also confirms that an owner handing over is the same person. |
| `app/routes/auth.$provider.ts` | `auth.oauth` | The signing key for the OAuth flow cookie. |
| `app/routes/auth.$provider.callback.tsx` | `auth.oauth` | The OAuth throttle and the flow cookie's signing key. |
| `app/lib/.server/email/index.ts` | `email.outbox` | Delivers queued email for every organization. |
| `app/routes/email.unsubscribe.tsx` | `email.unsubscribe` | One-click unsubscribe links (signed; the person isn't signed in). |
| `app/lib/.server/team/sharing.ts` | `apps.lookup` | Finds a published app's organization by slug or share link (remix page, share page, share card). The app is then read in its own organization. |
| `app/lib/.server/team/error-log.ts` | `errors.log` | Saves buffered server errors, each to its own organization's log. |
| `app/lib/.server/team/sql.ts` | `migrations` | Schema changes and the backfill at startup, on the table owner's connection. |

Outside the Studio, with the same database settings:

- `apphost/host.mjs`: finds an app's organization from its host name or slug (`orgOfApp`, system pool).
- `worker/lib.mjs`: claims jobs and writes the worker heartbeat (system pool). Each job runs in its own organization.

## Table inventory

`app/lib/.server/team/org-schema.ts` lists every table, and `app/lib/.server/team/tenancy.pg.spec.ts` checks the list against the database. A table that is in neither list, or a tenant table without forced RLS and the policy, fails the tests.

### Tenant tables (one organization's data)

| Table | What | Uniqueness |
| --- | --- | --- |
| `organizations` | The organization (its `id` is the key). | `slug` unique across Devr |
| `org_members` | Membership and role. | one organization per person |
| `team_users` | People. | **email unique across Devr**; one owner per organization |
| `team_sessions` | Sign-in sessions. | token hash across Devr |
| `team_invites` | Invitations. | **token hash across Devr** |
| `team_password_resets` | Password reset links. | token hash across Devr |
| `team_identities` | Linked Google / GitHub accounts. | provider + subject across Devr |
| `team_audit` | Security activity. | |
| `team_projects` | Projects and chats. | `url_id` **per organization** (was global) |
| `team_project_snapshots` | Project files. | |
| `team_project_members` | Per-project sharing. | |
| `team_presence` | Who is in a project now. | |
| `team_project_secrets` | Project secrets (sealed). | |
| `team_project_library` | Library items used by a project. | |
| `team_library` | Design systems and skills. | `seed_key` **per organization** (was global) |
| `team_build_timings` | Build speed telemetry. | |
| `team_data_checkpoints` | App data checkpoints. | |
| `team_qa_snapshots` | App data before an automated check. | |
| `team_app_signins` | "Sign in with Devr" grants. | |
| `studio_apps` | Published apps. | **slug and share token across Devr** (they are host names and links) |
| `studio_app_releases`, `studio_app_files`, `studio_app_envs`, `studio_app_backends`, `studio_app_manifests` | Releases, built files, Dev / Prod, backend config, own-server manifests. | |
| `app_users`, `app_sessions`, `app_records`, `app_files`, `app_invites`, `app_connections` | Data inside published apps. | |
| `app_backups`, `app_backup_users`, `app_backup_records`, `app_backup_files` | Backups of app data. | |
| `workspace_settings` | Saved keys (sealed). | key **per organization** (`org_id, name`, was `name`) |
| `workspace_prefs`, `workspace_connectors`, `workspace_hosting`, `ai_budgets` | One row of settings each. | **per organization** (`org_id, id`, was `id = 1`) |
| `project_hosting`, `project_infra`, `infra_operations` | Hosting per project. | |
| `devr_jobs` | Background jobs. | |
| `devr_error_log` | Recent server errors (redacted), the newest 20 per organization. | |
| `ai_usage`, `member_ai_keys`, `member_ai_limits` | AI spend, people's own keys, per-person limits. | |
| `email_outbox` | Queued and sent email. | dedupe key **per organization** (was global) |
| `email_preferences` | Per-person email choices. | |
| `email_verifications` | Email verification links of the hosted signup (hashed); empty on your own server. | token hash across Devr |

### Global tables (no organization's data; system path only)

| Table | What |
| --- | --- |
| `team_login_attempts` | Failed sign-ins by email and IP. Throttling works across Devr. |
| `team_reset_requests` | "Forgot password?" and signup attempts by email and IP. Signup rows use the key `signup:<email>`. |
| `email_settings` | The key that signs unsubscribe links. Readable by every request, written at startup. |
| `devr_workers` | Worker heartbeats ("is the worker running"). Readable by every request. |

## The migration

You don't run anything: it runs on every start, inside `ensureSchema`'s transaction and advisory lock (`app/lib/.server/team/sql.ts`, `org-schema.ts`). It is **idempotent** and **never drops data**:

1. Creates `organizations` and `org_members`. Inserts the organization `default`, named after the current owner if there is one. Backfills `org_members` from `team_users`.
2. Adds `org_id` to every tenant table with the constant default `'default'`. On Postgres 11 and later this is a metadata-only change, with no table rewrite. It then switches the default to the connection's organization, and creates the `org_id` index.
3. Changes "unique in the team" constraints to "unique in the organization" (see the table above). For each one it drops the old constraint and adds the new one in the same transaction. Existing data already satisfies both.
4. Enables and forces RLS and creates the policies. It drops any *other* policy on these tables (there were none).
5. Creates the role `devr_tenant`, grants it to the login role, and grants it the tables and sequences.

Each step checks the catalog first, so a second run changes nothing and takes no table locks.

The first deploy takes short `ACCESS EXCLUSIVE` locks while it alters each table. It also builds the `org_id` indexes and the new unique indexes (`team_projects`, `team_library`, `email_outbox`) inside the transaction, not `CONCURRENTLY`. On a large `team_project_snapshots`, `app_records` or `ai_usage` table this can take some seconds, and requests wait for it. Plan the first deploy for a quiet moment.

**Order of the update:** the Studio migrates (`docker compose up -d --build` restarts everything, so this takes care of itself). The app host and the worker check at startup whether `devr_tenant` exists, and use it from then on. Restart (redeploy) them after the Studio's first start on the new version. Until then they keep working on their login role without RLS, as before.

## Tests

- `app/lib/.server/team/tenancy.pg.spec.ts`: lists every table in the database and checks it against the inventory. It checks forced RLS and the expected policies, and that `devr_tenant` doesn't bypass RLS. It then writes a row for organization A and one for B into **every** tenant table and proves, through the Studio's own connections:
  - A sees only A's rows.
  - A can't update, delete, insert or move B's rows.
  - With no organization, nothing is readable or writable.
  - The system path sees both.
- `app/lib/.server/team/system-path.spec.ts`: every use of the system path is listed above with its reason.
- `app/lib/.server/team/cross-org-routes.pg.spec.ts`: every route in `app/routes.ts`, acting as organization A against organization B's ids, answers 404 / 403 and leaks nothing. A route that isn't covered fails the test.
- `apphost/orgs.pg.test.mjs` and `worker/orgs.pg.test.mjs`: the app host serves each app in its own organization, and the worker runs each job in its own.

Run the Postgres specs against a throwaway database:

```
TEST_DATABASE_URL=postgres://localhost/devr_test npx vitest --run --no-file-parallelism $(find app -name "*.pg.spec.ts")
```
