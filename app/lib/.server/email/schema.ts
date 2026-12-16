import { PREFERENCE_COLUMNS } from './preferences';
import { randomToken } from '~/lib/.server/team/password';
import type { Sql } from '~/lib/.server/team/sql';

/*
 * Email tables, created with the team schema (both editions):
 *
 * - email_outbox: every email Devr sends, queued first and then delivered;
 *   dedupe_key is unique per organization, so the same notice (a callback delivered twice, a
 *   double click) is only ever sent once. Bodies are emptied once a row is
 *   sent or given up on, and sealed with TEAM_SECRET_KEY while they wait when
 *   that key is set (invite and reset links are in them).
 * - email_preferences: per person, the optional kinds they want (essential
 *   mail is always on). No row means the defaults (everything on).
 * - email_settings: the key that signs one-click unsubscribe links.
 * - team_reset_requests: "Forgot password?" requests, for rate limits.
 */

export async function ensureEmailSchema(tx: Sql): Promise<void> {
  await tx`
    create table if not exists email_outbox (
      id bigserial primary key,
      kind text not null,
      to_address text not null,
      subject text not null,
      body_html text not null default '',
      body_text text not null default '',
      headers jsonb,
      sealed boolean not null default false,
      dedupe_key text not null unique,
      status text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
      attempts integer not null default 0,
      last_error text,
      next_attempt_at timestamptz not null default now(),
      claimed_at timestamptz,
      created_at timestamptz not null default now(),
      sent_at timestamptz
    )`;

  await tx`create index if not exists email_outbox_due_idx on email_outbox(next_attempt_at) where status = 'queued'`;
  await tx`create index if not exists email_outbox_created_idx on email_outbox(created_at desc)`;

  await tx`
    create table if not exists email_preferences (
      user_id uuid primary key references team_users(id) on delete cascade,
      product_updates boolean not null default true,
      updated_at timestamptz not null default now()
    )`;

  // One on/off column per optional kind of mail the Cloud code adds (checked names, see preferences.ts).
  for (const column of PREFERENCE_COLUMNS) {
    await tx.unsafe(`alter table email_preferences add column if not exists ${column} boolean not null default true`);
  }

  await tx`
    create table if not exists email_settings (
      id smallint primary key default 1 check (id = 1),
      signing_key text not null
    )`;
  await tx`insert into email_settings (id, signing_key) values (1, ${randomToken()}) on conflict (id) do nothing`;

  await tx`
    create table if not exists team_reset_requests (
      id bigserial primary key,
      email text not null,
      ip text not null,
      requested_at timestamptz not null default now()
    )`;
  await tx`create index if not exists team_reset_requests_email_idx on team_reset_requests(email, requested_at)`;
  await tx`create index if not exists team_reset_requests_ip_idx on team_reset_requests(ip, requested_at)`;

  // Links people request themselves ("Forgot password?") live 30 minutes; admin-made links stay as they were.
  await tx`alter table team_password_resets add column if not exists self_service boolean not null default false`;
}
