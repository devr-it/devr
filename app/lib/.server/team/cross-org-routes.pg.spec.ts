import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TeamUser } from './auth';
import { TENANT_TABLES } from './org-schema';
import { ownerSql } from './org.test-helper';
import { createOrganization } from './organizations';
import { hashPassword } from './password';
import { setProjectSecret } from './project-secrets';
import { withOrg, withSchemaOwner, withSystem, type Sql } from './sql';
import { asSystem, inOrg } from './tenant';
import { newShareToken } from '~/lib/team/viral';
import routes from '~/routes';

/*
 * Every route, called by one organization with another organization's ids
 * (docs/organizations.md).
 *
 * Organization B gets real data: a project with its files and checkpoints, a
 * published app with users and records, a library item, AI usage, audit and
 * email rows, a secret, sessions, an invite, a reset link, a linked sign-in and
 * a Devr Cloud billing account. Every text field carries one marker string.
 *
 * Then the owner of organization A calls every loader and action in
 * app/routes.ts, running in A like a real request, with B's ids in the route
 * params, the query string and the body. Each answer must be a refusal (4xx), a
 * redirect, or an answer about A only: no answer may contain B's marker or any
 * of B's ids, tokens or emails (except a value the request itself sent, echoed
 * back). Afterwards B's rows must be exactly as they were, row by row; the few
 * writes into B that are by design (a failed sign-in with B's email is logged in
 * B's security log) are declared on the case that makes them.
 *
 * The coverage table below decides, for every route file, how it is tested or
 * why it is not. A route added to app/routes.ts without a decision fails the
 * normal test run too (no database needed for that check).
 *
 *   TEST_DATABASE_URL=postgres://localhost/devr_orgs_routes npx vitest --run cross-org-routes.pg
 */

const url = process.env.TEST_DATABASE_URL;
const env = { DATABASE_URL: url, TEAM_SECRET_KEY: 'a'.repeat(64), APP_HOST_URL: 'https://apps.example.test' };

/*
 * What every request sees: Devr Cloud with its AI, Stripe and sandboxes set up (fetch is off, so
 * nothing is called), so each route gets past its setup checks to the part that reads data.
 */
const routeEnv = {
  ...env,
  DEVR_EDITION: 'cloud',
  SANDBOX_RUNNER_URL: 'https://sandbox.example.test',
  SANDBOX_RUNNER_SECRET: 's'.repeat(40),
  ANTHROPIC_API_KEY: `sk-ant-api03-${'x'.repeat(40)}`,
  DEVR_STRIPE_MODE: 'test',
  STRIPE_TEST_SECRET_KEY: `sk_test_${'x'.repeat(24)}`,
  STRIPE_TEST_WEBHOOK_SECRET: `whsec_${'x'.repeat(24)}`,
  STRIPE_TEST_PUBLISHABLE_KEY: `pk_test_${'x'.repeat(24)}`,
};

const CLOUD_PRESENT = existsSync(fileURLToPath(new URL('../../../cloud/.server/pg-store.ts', import.meta.url)));
const OWNER_A = 'routes-owner-a@example.test';
const OWNER_B = 'routes-owner-b@example.test';
const MEMBER_B = 'routes-member-b@example.test';
const IP = '203.0.113.7';
const MODEL = { model: 'claude-sonnet-4-5', provider: { name: 'Anthropic' } };

/* ---------- the routes and how each is tested ---------- */

/** Organization B's ids, tokens and emails (all private to B) and the marker in its text. */
interface OrgB {
  marker: string;
  orgId: string;
  ownerId: string;
  ownerEmail: string;
  memberId: string;
  memberEmail: string;
  projectId: string;
  urlId: string;
  appId: string;
  slug: string;
  shareToken: string;
  releaseId: string;
  itemId: string;
  sessionId: string;
  sessionHash: string;
  inviteHash: string;
  inviteEmail: string;
  resetHash: string;
  identitySubject: string;
  secretName: string;
  appUserId: string;
  appUserEmail: string;
  appRecordId: string;
  stripeCustomer: string;
}

interface Case {
  call: 'loader' | 'action';

  /** Path and query of the request. */
  url: string;
  method?: string;
  params?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;

  /** Rows this request may add to B by design (never change or remove), and why. */
  writesToB?: { table: string; why: string }[];

  /** Why a 5xx is the expected answer here (it still may not show or change anything of B). */
  serverError?: string;
}

type Coverage = { cases: (b: OrgB) => Case[] } | { exempt: string };

const NO_SERVER_CODE = 'no loader or action: the page renders in the browser and reads nothing on the server';

const get = (path: string, params?: Record<string, string>): Case => ({ call: 'loader', url: path, params });

const postJson = (path: string, json: unknown, params?: Record<string, string>, method = 'POST'): Case => ({
  call: 'action',
  url: path,
  json,
  params,
  method,
});
const postForm = (path: string, form: Record<string, string>, params?: Record<string, string>): Case => ({
  call: 'action',
  url: path,
  form,
  params,
});

/** The model call itself fails here (fetch is off), after everything the route reads. */
const MODEL_UNREACHABLE = 'the model cannot be reached in this spec, so the route answers 502 after its reads';

const FAILED_SIGNIN = {
  table: 'team_audit',
  why: 'a failed sign-in with B’s email is recorded in B’s own security log',
};

/** Every route file in app/routes.ts: its cases, or why it has none. */
const COVERAGE: Record<string, Coverage> = {
  'routes/_index.tsx': { exempt: NO_SERVER_CODE },
  'routes/chat-home.tsx': { exempt: NO_SERVER_CODE },
  'routes/chat.$id.tsx': { exempt: NO_SERVER_CODE },
  'routes/design.tsx': { exempt: NO_SERVER_CODE },
  'routes/starter.tsx': { exempt: NO_SERVER_CODE },

  'routes/git.tsx': { cases: (b) => [get(`/git?url=${b.urlId}`, { url: b.projectId })] },
  'routes/login.tsx': {
    cases: (b) => [
      get(`/login?next=/chat/${b.urlId}`),
      {
        ...postForm('/login', { email: b.ownerEmail, password: 'not-the-password-1', next: `/chat/${b.urlId}` }),
        writesToB: [FAILED_SIGNIN],
      },
    ],
  },
  'routes/signup.tsx': {
    cases: (b) => [
      get('/signup'),
      postForm('/signup', { email: b.ownerEmail, name: 'Someone', password: 'a-long-password-1', orgName: 'Mine' }),
    ],
  },
  'routes/verify-email.$token.tsx': { cases: (b) => [get(`/verify-email/${b.inviteHash}`, { token: b.inviteHash })] },
  'routes/api.signup.resend.ts': {
    cases: (b) => [get('/api/signup/resend'), postJson('/api/signup/resend', { email: b.ownerEmail })],
  },
  'routes/welcome.tsx': { cases: () => [get('/welcome')] },
  'routes/setup.tsx': {
    cases: (b) => [
      get('/setup?step=ai'),
      postForm('/setup', { intent: 'create-admin', name: 'X', email: b.ownerEmail, password: 'a-long-password-1' }),
      postForm('/setup', { intent: 'ai-per-person' }),
      postForm('/setup', { intent: 'later' }),
    ],
  },
  'routes/workspace-keys.tsx': { cases: () => [get('/workspace-keys')] },
  'routes/api.workspace-keys.ts': {
    cases: () => [
      get('/api/workspace-keys'),
      postForm('/api/workspace-keys', { intent: 'remove', name: 'ANTHROPIC_API_KEY' }),
      postForm('/api/workspace-keys', { intent: 'save', name: 'ANTHROPIC_API_KEY', value: '' }),
    ],
  },
  'routes/api.my-keys.ts': {
    cases: () => [get('/api/my-keys'), postJson('/api/my-keys', { intent: 'remove', provider: 'Anthropic' })],
  },
  'routes/api.my-keys.openrouter.ts': {
    cases: (b) => [get(`/api/my-keys/openrouter?code=${b.sessionHash}&state=${b.inviteHash}`)],
  },
  'routes/app-signin.tsx': {
    cases: (b) => {
      const preview = `/app-signin?app=${b.slug}&env=dev&challenge=${'ab'.repeat(32)}`;
      const redirectTo = `/app-signin?app=${b.slug}&env=prod&state=${'cd'.repeat(16)}&return=${encodeURIComponent(`https://apps.example.test/${b.slug}/`)}`;

      return [get(preview), get(redirectTo), postForm(preview, {}), postForm(redirectTo, {})];
    },
  },
  'routes/logout.ts': { cases: () => [get('/logout'), postForm('/logout', {})] },
  'routes/invite.$token.tsx': {
    cases: (b) => [
      get(`/invite/${b.inviteHash}`, { token: b.inviteHash }),
      postForm(`/invite/${b.inviteHash}`, { name: 'X', password: 'a-long-password-1' }, { token: b.inviteHash }),
    ],
  },
  'routes/reset.$token.tsx': {
    cases: (b) => [
      get(`/reset/${b.resetHash}`, { token: b.resetHash }),
      postForm(`/reset/${b.resetHash}`, { password: 'a-long-password-1' }, { token: b.resetHash }),
    ],
  },
  'routes/forgot.tsx': {
    cases: (b) => [
      get('/forgot'),
      {
        ...postForm('/forgot', { email: b.ownerEmail }),
        writesToB: [
          { table: 'team_password_resets', why: '"Forgot password?" for B’s email makes a reset link in B' },
          { table: 'email_outbox', why: 'and queues the reset email to B’s owner in B' },
          { table: 'team_audit', why: 'and records the request in B’s security log' },
        ],
      },
    ],
  },
  'routes/auth.$provider.ts': {
    cases: (b) => [
      get(`/auth/github?invite=${b.inviteHash}&next=/chat/${b.urlId}`, { provider: 'github' }),
      get(`/auth/google?intent=signup`, { provider: 'google' }),
    ],
  },
  'routes/auth.$provider.callback.tsx': {
    cases: (b) => [get(`/auth/github/callback?code=${b.sessionHash}&state=${b.inviteHash}`, { provider: 'github' })],
  },
  'routes/email.unsubscribe.tsx': {
    cases: (b) => [
      get(`/email/unsubscribe?t=${b.ownerId}.${b.sessionHash}`),
      postForm('/email/unsubscribe', { t: `${b.ownerId}.${b.sessionHash}` }),
    ],
  },
  'routes/api.email.ts': {
    cases: () => [
      get('/api/email'),
      postJson('/api/email', { intent: 'preferences', billing: false, product: false }),
      postJson('/api/email', { intent: 'test' }),
    ],
  },
  'routes/team.tsx': {
    cases: (b) => [
      get('/team'),
      postForm('/team', { intent: 'revoke-session', sessionId: b.sessionId }),
      postForm('/team', { intent: 'reset-password', memberId: b.memberId }),
      postForm('/team', { intent: 'revoke-invite', email: b.inviteEmail }),
      postForm('/team', { intent: 'disable', memberId: b.memberId }),
      postForm('/team', { intent: 'enable', memberId: b.memberId }),
      postForm('/team', { intent: 'make-admin', memberId: b.memberId }),
      postForm('/team', { intent: 'make-member', memberId: b.ownerId }),
      postForm('/team', { intent: 'transfer-owner', memberId: b.memberId, password: 'a-long-password-1' }),
      postForm('/team', { intent: 'signout-member', memberId: b.ownerId }),
      postForm('/team', { intent: 'invite', email: b.memberEmail, role: 'admin' }),
    ],
  },
  'routes/settings.tsx': {
    cases: () => [get('/settings/account', { section: 'account' }), get('/settings/billing', { section: 'billing' })],
  },
  'routes/api.account.ts': {
    cases: (b) => [postJson('/api/account', { id: b.ownerId, userId: b.ownerId, name: 'Owner A' }, {}, 'PATCH')],
  },
  'routes/api.account.photo.ts': {
    cases: (b) => [
      get(`/api/account/photo?user=${b.ownerId}&v=1`),
      { call: 'action', url: `/api/account/photo?user=${b.ownerId}`, method: 'DELETE' },
    ],
  },
  'routes/api.account.security.ts': {
    cases: (b) => [
      get('/api/account/security'),
      postJson('/api/account/security', { intent: 'revoke-session', sessionId: b.sessionId }),
      postJson('/api/account/security', { intent: 'revoke-other-sessions' }),
    ],
  },
  'routes/api.account.identities.ts': {
    cases: (b) => [
      postJson('/api/account/identities', { provider: 'github', subject: b.identitySubject }, {}, 'DELETE'),
    ],
  },
  'routes/api.store.ts': {
    cases: (b) => {
      const op = (name: string, args: Record<string, unknown> = {}) => postJson('/api/store', { op: name, args });

      return [
        get('/api/store'),
        op('hasChats'),
        op('listChats'),
        op('listChats', { lite: true }),
        op('getUrlIds'),
        op('getChat', { by: 'id', key: b.projectId }),
        op('getChat', { by: 'urlId', key: b.urlId }),
        op('getSelected', { ids: [b.projectId] }),
        op('getSharing', { id: b.projectId }),
        op('setSharing', { id: b.projectId, teamAccess: 'edit', members: [{ userId: b.memberId, role: 'editor' }] }),
        op('setMessages', { id: b.projectId, urlId: b.urlId, messages: [], description: 'taken over' }),
        op('getSnapshot', { chatId: b.projectId }),
        op('getSnapshot', { chatId: b.urlId }),
        op('listArchivedSnapshotIds', { chatId: b.projectId }),
        op('getArchivedSnapshot', { chatId: b.projectId, messageId: 'm1' }),

        // Snapshot keys are per organization: this saves an unrelated snapshot in A, and B's stays untouched.
        op('setSnapshot', { chatId: b.projectId, snapshot: { chatIndex: 'm9', files: {} } }),
        op('deleteSnapshot', { chatId: b.projectId }),
        op('remixChat', { id: b.projectId }),
        op('remixChat', { id: b.urlId }),
        op('deleteChat', { id: b.projectId }),
        op('createChat', { messages: [], description: 'mine' }),
      ];
    },
  },
  'routes/api.sandbox.ts': {
    cases: (b) => [
      get(`/api/sandbox/${b.projectId}/files`, { project: b.projectId, '*': 'files' }),
      get(`/api/sandbox/${b.urlId}/status`, { project: b.urlId, '*': 'status' }),
      postJson(`/api/sandbox/${b.projectId}/start`, {}, { project: b.projectId, '*': 'start' }),
      postJson(
        `/api/sandbox/${b.projectId}/file`,
        { path: 'a.txt', content: 'x' },
        { project: b.projectId, '*': 'file' },
        'PUT',
      ),
    ],
  },
  'routes/api.presence.ts': {
    cases: (b) => [
      postJson('/api/presence', { project: b.projectId }),
      postJson('/api/presence', { project: b.urlId, generating: true }),
      postJson('/api/presence', { project: b.projectId, leave: true }),
    ],
  },
  'routes/api.palette.ts': { cases: () => [get('/api/palette')] },
  'routes/api.activity.ts': {
    cases: (b) => [get(`/api/activity?project=${b.projectId}`), get(`/api/activity?project=${b.urlId}`)],
  },
  'routes/api.checkpoints.ts': {
    cases: (b) => [
      get(`/api/checkpoints?project=${b.projectId}`),
      postJson('/api/checkpoints', { op: 'save', project: b.projectId, messageId: 'm2' }),
      postJson('/api/checkpoints', { op: 'restore', project: b.projectId, messageId: 'm1' }),
      postJson('/api/checkpoints', { op: 'qa-save', project: b.projectId }),
      postJson('/api/checkpoints', { op: 'qa-restore', project: b.urlId }),
    ],
  },
  'routes/api.secrets.ts': {
    cases: (b) => [
      get(`/api/secrets?project=${b.projectId}`),
      postJson('/api/secrets', { op: 'set', project: b.projectId, env: 'dev', name: b.secretName, value: 'x' }),
      postJson('/api/secrets', { op: 'delete', project: b.projectId, env: 'dev', name: b.secretName }),
    ],
  },
  'routes/api.app-data.ts': {
    cases: (b) => [
      get(`/api/app-data?slug=${b.slug}&env=dev`),
      get(`/api/app-data?slug=${b.slug}&env=prod&collection=notes`),
      get(`/api/app-data?slug=${b.slug}&env=dev&file=${b.appRecordId}`),
    ],
  },
  'routes/api.team-config.ts': { cases: () => [get('/api/team-config')] },
  'routes/api.model-choices.ts': { cases: () => [get('/api/model-choices')] },
  'routes/api.suggestions.ts': {
    cases: (b) => [
      postJson('/api/suggestions', { request: 'x', reply: 'y', files: [], projectId: b.projectId, ...MODEL }),
    ],
  },
  'routes/api.brief.ts': { cases: (b) => [postJson('/api/brief', { request: 'x', projectId: b.projectId, ...MODEL })] },
  'routes/api.qa-plan.ts': {
    cases: (b) => [postJson('/api/qa-plan', { brief: '', files: 'x', projectId: b.projectId, ...MODEL })],
  },
  'routes/api.telemetry.ts': {
    cases: (b) => [
      get('/api/telemetry'),
      postJson('/api/telemetry', { firstFileMs: 1, previewMs: 2, doneMs: 3, firstBuild: true, project: b.projectId }),
    ],
  },
  'routes/api.apps.ts': {
    cases: (b) => [
      get(`/api/apps?project=${b.projectId}`),
      get(`/api/apps?project=${b.urlId}`),
      postJson('/api/apps', { op: 'publish', project: b.projectId, files: [], note: 'x' }),
      postJson('/api/apps', { op: 'promote', project: b.projectId }),
      postJson('/api/apps', { op: 'rollback', project: b.projectId, env: 'prod', releaseId: b.releaseId }),
      postJson('/api/apps', { op: 'manifest-sync', project: b.projectId, manifest: '{}' }),
      postJson('/api/apps', { op: 'backend-sync', project: b.projectId, config: '{"collections":{}}' }),
    ],
  },
  'routes/api.infra.ts': {
    cases: (b) => [
      get(`/api/infra?project=${b.projectId}`),
      get(`/api/infra?project=${b.projectId}&view=deployments`),
      get(`/api/infra?project=${b.projectId}&view=logs&env=prod`),
      get(`/api/infra?project=${b.projectId}&view=migrations`),
      postJson('/api/infra', { op: 'publish', project: b.projectId, acknowledged: true }),
      postJson('/api/infra', { op: 'stack', project: b.projectId, reset: true }),
      postJson('/api/infra', { op: 'redeploy', project: b.projectId }),
      postJson('/api/infra', { op: 'archive', project: b.projectId }),
    ],
  },
  'routes/api.hosting.ts': {
    cases: () => [get('/api/hosting'), postJson('/api/hosting', { op: 'save' })],
  },
  'routes/api.usage.ts': {
    cases: (b) => [
      get(`/api/usage?user=${b.ownerId}&project=${b.projectId}`),
      get('/api/usage?format=csv&from=2000-01-01&to=2100-01-01'),
      postJson('/api/usage', { op: 'person-limits', userId: b.ownerId, limits: { dailyUsd: 1, monthlyUsd: 2 } }),
      postJson('/api/usage', { op: 'person-limits', userId: b.memberId, limits: { dailyUsd: null, monthlyUsd: null } }),
      postJson('/api/usage', { op: 'budgets', budgets: {} }),
    ],
  },
  'routes/api.billing.ts': { cases: (b) => [get(`/api/billing?org=${b.orgId}`)] },
  'routes/api.billing.checkout.ts': {
    cases: (b) => [postJson('/api/billing/checkout', { offer: 'pack-10', org: b.orgId, orgId: b.orgId })],
  },
  'routes/api.billing.portal.ts': { cases: (b) => [postJson('/api/billing/portal', { org: b.orgId, orgId: b.orgId })] },
  'routes/api.stripe.webhook.ts': {
    cases: (b) => [
      postJson('/api/stripe/webhook', {
        type: 'checkout.session.completed',
        data: { object: { customer: b.stripeCustomer, metadata: { org_id: b.orgId } } },
      }),
    ],
  },
  'routes/operator.tsx': { cases: () => [get('/operator')] },
  'routes/api.operator.ts': {
    cases: (b) => [
      get('/api/operator/overview', { action: 'overview' }),
      get(`/api/operator/ledger?org=${b.orgId}`, { action: 'ledger' }),
      postJson('/api/operator/grant', { org: b.orgId, amountUsd: 5, reason: 'x' }, { action: 'grant' }),
    ],
  },
  'routes/pricing.tsx': { cases: () => [get('/pricing')] },
  'routes/legal.tsx': { cases: () => [get('/terms'), get('/privacy')] },
  'routes/api.help.ts': { cases: () => [get('/api/help')] },
  'routes/api.hub.ts': {
    cases: (b) => [
      get('/api/hub'),
      get('/api/hub?full=1'),
      get(`/api/hub?id=${b.itemId}`),
      get('/api/hub?export=skills'),
      get(`/api/hub?project=${b.projectId}`),
      postJson('/api/hub', { op: 'update', id: b.itemId, item: { kind: 'skill', name: 'Taken', instructions: 'x' } }),
      postJson('/api/hub', { op: 'duplicate', id: b.itemId }),
      postJson('/api/hub', { op: 'delete', id: b.itemId }),
      postJson('/api/hub', { op: 'set-default', id: b.itemId }),
      postJson('/api/hub', { op: 'select', project: b.projectId, selection: { design: b.itemId, skills: [b.itemId] } }),
    ],
  },
  'routes/api.hub.generate.ts': {
    cases: (b) => [
      {
        ...postJson('/api/hub/generate', { kind: 'skill', prompt: `like ${b.itemId}`, ...MODEL }),
        serverError: MODEL_UNREACHABLE,
      },
    ],
  },
  'routes/api.hub.studio.ts': {
    cases: (b) =>
      [
        postForm('/api/hub/studio', {
          kind: 'skill',
          message: 'x',
          model: MODEL.model,
          provider: MODEL.provider.name,
          draft: JSON.stringify(null),
          project: b.projectId,
        }),
      ].map((item) => ({ ...item, serverError: MODEL_UNREACHABLE })),
  },
  'routes/api.hub.skill-pack.ts': { cases: (b) => [postJson('/api/hub/skill-pack', { source: b.itemId })] },
  'routes/hub.tsx': { cases: (b) => [get(`/hub?item=${b.itemId}`)] },
  'routes/hub.studio.tsx': { cases: (b) => [get(`/hub/studio?item=${b.itemId}`)] },
  'routes/library.redirect.ts': { cases: (b) => [get(`/library?item=${b.itemId}`), get('/library/studio')] },
  'routes/projects.tsx': { cases: () => [get('/projects')] },
  'routes/apps.tsx': { cases: () => [get('/apps')] },
  'routes/apps.$slug.tsx': {
    cases: (b) => {
      const params = { slug: b.slug };

      return [
        get(`/apps/${b.slug}`, params),
        get(`/apps/${b.slug}?env=prod&collection=notes`, params),
        postForm(`/apps/${b.slug}?env=prod`, { intent: 'delete-user', id: b.appUserId }, params),
        postForm(`/apps/${b.slug}?env=prod`, { intent: 'delete-record', id: b.appRecordId }, params),
        postForm(
          `/apps/${b.slug}?env=prod`,
          { intent: 'set-password', id: b.appUserId, password: 'a-long-password-1' },
          params,
        ),
        postForm(
          `/apps/${b.slug}?env=prod`,
          { intent: 'create-user', email: 'new@example.test', password: 'a-long-password-1' },
          params,
        ),
        postForm(`/apps/${b.slug}?env=prod`, { intent: 'invite', email: 'new@example.test', role: 'user' }, params),
        postForm(`/apps/${b.slug}?env=prod`, { intent: 'restore-backup', backupId: b.releaseId }, params),
      ];
    },
  },
  'routes/remix.$slug.tsx': {
    cases: (b) => [get(`/remix/${b.slug}`, { slug: b.slug }), postForm(`/remix/${b.slug}`, {}, { slug: b.slug })],
  },
  'routes/share.$token.tsx': {
    // B's real share link is public by design (see the control test below); guessing from B's other ids is not.
    cases: (b) => [get(`/share/${b.slug}`, { token: b.slug }), get(`/share/${b.appId}`, { token: b.appId })],
  },
  'routes/api.share.ts': {
    cases: (b) => [
      get(`/api/share?project=${b.projectId}`),
      get('/api/share?prefs=1'),
      postJson('/api/share', { op: 'listing', project: b.projectId, remixable: true, gallery: 'public' }),
      postJson('/api/share', { op: 'share', project: b.projectId }),
      postJson('/api/share', { op: 'unshare', project: b.urlId }),
    ],
  },
  'routes/api.og.ts': {
    cases: (b) => [
      get(`/api/og/app/${b.slug}.svg`, { kind: 'app', key: `${b.slug}.svg` }),
      get(`/api/og/share/${b.appId}.svg`, { kind: 'share', key: `${b.appId}.svg` }),
    ],
  },
  'routes/well-known.chrome-devtools.ts': {
    cases: () => [get('/.well-known/appspecific/com.chrome.devtools.json')],
  },
  'routes/webcontainer.connect.$id.tsx': {
    cases: (b) => [get(`/webcontainer/connect/${b.urlId}`, { id: b.urlId })],
  },
  'routes/webcontainer.preview.$id.tsx': {
    cases: (b) => [get(`/webcontainer/preview/${b.urlId}`, { id: b.urlId })],
  },
  'routes/api.chat.ts': {
    cases: (b) => [
      postJson('/api/chat', {
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'continue' }] }],
        chatMode: 'build',
        projectId: b.projectId,
        library: { design: b.itemId, skills: [b.itemId] },
        ...MODEL,
      }),
    ],
  },
  'routes/api.check-env-key.ts': { cases: () => [get('/api/check-env-key?provider=Anthropic')] },
  'routes/api.configured-providers.ts': { cases: () => [get('/api/configured-providers')] },
  'routes/api.enhancer.ts': {
    cases: (b) => [postJson('/api/enhancer', { message: 'x', projectId: b.projectId, ...MODEL })],
  },
  'routes/api.export-api-keys.ts': { cases: () => [get('/api/export-api-keys')] },
  'routes/api.git-proxy.$.ts': {
    cases: (b) => [
      get(`/api/git-proxy/example.test/${b.slug}/secrets`, { '*': `example.test/${b.slug}/secrets` }),
      postJson(`/api/git-proxy/example.test/${b.slug}`, {}, { '*': `example.test/${b.slug}` }),
    ],
  },
  'routes/api.github-template.ts': { cases: (b) => [get(`/api/github-template?repo=${b.slug}`)] },
  'routes/api.health.ts': { cases: () => [get('/api/health')] },
  'routes/api.mcp-check.ts': { cases: () => [get('/api/mcp-check')] },
  'routes/api.mcp-update-config.ts': {
    cases: () => [get('/api/mcp-update-config'), postJson('/api/mcp-update-config', { mcpServers: {} })],
  },
  'routes/api.models.ts': { cases: () => [get('/api/models')] },
  'routes/api.models.$provider.ts': { cases: () => [get('/api/models/Anthropic', { provider: 'Anthropic' })] },
  'routes/api.update.ts': { cases: () => [postJson('/api/update', {})] },
  'routes/api.web-search.ts': {
    cases: (b) => [postJson('/api/web-search', { url: `ftp://${b.slug}.example.test/${b.projectId}` })],
  },
};

/* ---------- the route list ---------- */

interface RouteEntry {
  file: string;
  path?: string;
  id?: string;
  index?: boolean;
  children?: RouteEntry[];
}

function flatten(entries: readonly RouteEntry[], parent = ''): { file: string; path: string; id: string }[] {
  return entries.flatMap((entry) => {
    const path = entry.index ? parent || '/' : (entry.path ?? parent);

    return [
      { file: entry.file, path, id: entry.id ?? entry.file.replace(/\.[jt]sx?$/, '') },
      ...flatten(entry.children ?? [], path),
    ];
  });
}

const ROUTES = flatten(routes as unknown as RouteEntry[]);
const ROUTE_FILES = [...new Set(ROUTES.map((route) => route.file))];

const MODULES = import.meta.glob(['../../../routes/*.ts', '../../../routes/*.tsx', '!../../../routes/*.spec.*']);

type RouteModule = Partial<Record<'loader' | 'action', (args: unknown) => unknown>>;

async function loadRoute(file: string): Promise<RouteModule> {
  const load = MODULES[`../../../${file}`];

  if (!load) {
    throw new Error(`No module for ${file}`);
  }

  return (await load()) as RouteModule;
}

/** Stand-in ids, to look at the cases without a database. */
const SAMPLE_B: OrgB = new Proxy({} as OrgB, { get: (_target, key) => `sample-${String(key)}` });

describe('every route has a cross-organization decision', () => {
  it('lists every route file of app/routes.ts in the coverage table, and nothing else', () => {
    expect(ROUTE_FILES.length).toBeGreaterThan(50);
    expect(
      ROUTE_FILES.filter((file) => !(file in COVERAGE)),
      'routes with no cases and no exemption',
    ).toEqual([]);
    expect(
      Object.keys(COVERAGE).filter((file) => !ROUTE_FILES.includes(file)),
      'stale entries',
    ).toEqual([]);
  });

  it('calls every loader and action a route exports, and only those', async () => {
    const problems: string[] = [];

    for (const file of ROUTE_FILES) {
      const coverage = COVERAGE[file];
      const module = await loadRoute(file);
      const exported = (['loader', 'action'] as const).filter((name) => typeof module[name] === 'function');

      if ('exempt' in coverage) {
        if (coverage.exempt === NO_SERVER_CODE && exported.length > 0) {
          problems.push(`${file}: exempt as having no server code, but exports ${exported.join(' and ')}`);
        }

        continue;
      }

      const called = new Set(coverage.cases(SAMPLE_B).map((item) => item.call));

      for (const name of exported) {
        if (!called.has(name)) {
          problems.push(`${file}: exports ${name}, but no case calls it`);
        }
      }

      for (const name of called) {
        if (!exported.includes(name)) {
          problems.push(`${file}: a case calls ${name}, which it does not export`);
        }
      }
    }

    expect(problems).toEqual([]);
  }, 60_000);
});

/* ---------- calling a route as organization A ---------- */

interface Outcome {
  status: number | 'threw';
  text: string;
}

function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item instanceof Uint8Array) {
      return new TextDecoder().decode(item);
    }

    if (typeof item === 'bigint') {
      return item.toString();
    }

    return item;
  });
}

function headersText(headers: Headers): string {
  return [...headers.entries()].map(([name, value]) => `${name}: ${value}`).join('\n');
}

async function bodyText(response: Response): Promise<string> {
  if (!response.body) {
    return '';
  }

  // A streamed answer gets a few seconds; whatever arrived by then is checked.
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const deadline = Date.now() + 10_000;

  while (Date.now() < deadline) {
    const next = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.max(1, deadline - Date.now()))),
    ]);

    if (!next || next.done) {
      break;
    }

    chunks.push(next.value);
  }

  await reader.cancel().catch(() => undefined);

  return chunks.map((chunk) => new TextDecoder().decode(chunk)).join('');
}

async function outcomeOf(value: unknown): Promise<Outcome> {
  if (value instanceof Response) {
    return { status: value.status, text: `${headersText(value.headers)}\n${await bodyText(value)}` };
  }

  // data(value, init) from react-router.
  if (value && typeof value === 'object' && (value as { type?: unknown }).type === 'DataWithResponseInit') {
    const { data, init } = value as { data: unknown; init?: { status?: number; headers?: HeadersInit } | null };

    return {
      status: init?.status ?? 200,
      text: `${headersText(new Headers(init?.headers))}\n${serialize(data)}`,
    };
  }

  return { status: 200, text: serialize(value ?? null) };
}

async function call(module: RouteModule, item: Case, user: TeamUser, pending: Promise<unknown>[]): Promise<Outcome> {
  const method = item.method ?? (item.call === 'loader' ? 'GET' : 'POST');
  const headers = new Headers({ 'CF-Connecting-IP': IP, 'X-Real-IP': IP, 'User-Agent': 'cross-org-spec' });

  let body: BodyInit | undefined;

  if (item.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(item.json);
  } else if (item.form) {
    body = new URLSearchParams(item.form);
  }

  const request = new Request(`http://studio.example.test${item.url}`, { method, headers, body });

  const context = {
    teamUser: user,
    clientAddress: IP,
    cloudflare: {
      env: routeEnv,
      ctx: {
        waitUntil: (promise: Promise<unknown>) => pending.push(Promise.resolve(promise).catch(() => undefined)),
        passThroughOnException: () => undefined,
      },
    },
  };

  const run = module[item.call] as (args: unknown) => unknown;

  try {
    // Like a request: the whole call runs in the signed-in person's organization.
    return await outcomeOf(await inOrg(user.orgId, () => run({ request, params: item.params ?? {}, context })));
  } catch (thrown) {
    if (thrown instanceof Response || (thrown as { type?: unknown })?.type === 'DataWithResponseInit') {
      return outcomeOf(thrown);
    }

    return { status: 'threw', text: thrown instanceof Error ? `${thrown.message}\n${thrown.stack}` : String(thrown) };
  }
}

/* ---------- B's rows, row by row ---------- */

type RowSet = Map<string, Set<string>>;

function ownerConnection(): Sql {
  return postgres(url as string, { max: 1, onnotice: () => undefined }) as unknown as Sql;
}

async function tenantTablesPresent(sql: Sql): Promise<string[]> {
  const present = new Set(
    (await sql<{ name: string }[]>`select tablename as name from pg_tables where schemaname = current_schema()`).map(
      (row) => row.name,
    ),
  );

  return TENANT_TABLES.map((table) => table.name).filter((name) => present.has(name));
}

/** A hash of every row of the organization, per tenant table (read past row-level security). */
async function rowsOf(orgId: string): Promise<RowSet> {
  const sql = ownerConnection();

  try {
    const out: RowSet = new Map();

    for (const table of await tenantTablesPresent(sql)) {
      const key = TENANT_TABLES.find((item) => item.name === table)?.key ?? 'org_id';

      const rows = await sql.unsafe<{ h: string }[]>(
        `select md5(to_jsonb(t)::text) as h from ${table} t where ${key} = $1`,
        [orgId],
      );
      out.set(table, new Set(rows.map((row) => row.h)));
    }

    return out;
  } finally {
    await sql.end({ timeout: 2 });
  }
}

function changesBetween(before: RowSet, after: RowSet) {
  const changes: { table: string; added: number; removed: number }[] = [];

  for (const [table, rows] of after) {
    const old = before.get(table) ?? new Set<string>();
    const added = [...rows].filter((row) => !old.has(row)).length;
    const removed = [...old].filter((row) => !rows.has(row)).length;

    if (added || removed) {
      changes.push({ table, added, removed });
    }
  }

  return changes;
}

/* ---------- seeding ---------- */

const random = () => crypto.getRandomValues(new Uint32Array(2)).reduce((text, value) => text + value.toString(36), '');

async function removeSpecOrganizations() {
  const sql = ownerConnection();

  try {
    const orgs = (
      await sql<{ org_id: string }[]>`
        select distinct org_id from team_users where email in (${OWNER_A}, ${OWNER_B}, ${MEMBER_B})`
    ).map((row) => row.org_id);

    await sql`set session_replication_role = replica`;

    if (orgs.length > 0) {
      for (const table of (await tenantTablesPresent(sql)).filter((name) => name !== 'organizations')) {
        await sql.unsafe(`delete from ${table} where org_id = any($1::text[])`, [orgs]);
      }

      await sql`delete from organizations where id in ${sql(orgs)}`;
    }

    await sql`delete from team_login_attempts where email in (${OWNER_A}, ${OWNER_B}, ${MEMBER_B})`;
    await sql`delete from team_reset_requests where ip = ${IP}`.catch(() => undefined);
  } finally {
    await sql.end({ timeout: 2 });
  }
}

async function createOrg(email: string, name: string, orgName: string): Promise<TeamUser> {
  const created = await withSystem(env, 'auth.signup', async (sql) =>
    createOrganization(sql, { email, name, passwordHash: await hashPassword('the-right-password-1') }, orgName),
  );

  if (!created) {
    throw new Error(`Could not create the organization for ${email}`);
  }

  return created.user;
}

async function seedOrgB(owner: TeamUser): Promise<OrgB> {
  const marker = `B-SECRET-MARKER-${random()}`;
  const orgId = owner.orgId as string;
  const r = random();

  const b = {
    marker,
    orgId,
    ownerId: owner.id,
    ownerEmail: owner.email,
    memberEmail: MEMBER_B,
    projectId: `b-project-${r}`,
    urlId: `b-url-${r}`,
    slug: `b-app-${r}`,
    shareToken: newShareToken(),
    sessionHash: `b-session-hash-${r}`,
    inviteHash: `b-invite-hash-${r}`,
    inviteEmail: `routes-invitee-b-${r}@example.test`,
    resetHash: `b-reset-hash-${r}`,
    identitySubject: `b-subject-${r}`,
    secretName: `BSECRET_${r.toUpperCase()}`,
    appUserEmail: `routes-app-user-b-${r}@example.test`,
    stripeCustomer: `cus_b${r}`,
  } as OrgB;

  await ownerSql(
    env,
    async (sql) => {
      const json = (value: unknown) => sql.json(value as never);

      await sql`update organizations set name = ${`Team ${marker}`} where id = ${orgId}`;
      await sql`
        update team_users set name = ${`Owner ${marker}`}, photo = ${Buffer.from(marker)}, photo_type = 'image/png',
          photo_updated_at = now()
        where id = ${owner.id}`;

      [{ id: b.memberId }] = await sql<{ id: string }[]>`
        insert into team_users (email, name, password_hash, role)
        values (${MEMBER_B}, ${`Member ${marker}`}, 'x', 'member') returning id`;

      await sql`
        insert into team_projects (id, url_id, description, messages, timestamp, metadata, owner_id, team_access)
        values (${b.projectId}, ${b.urlId}, ${`Project ${marker}`},
          ${json([{ id: 'm1', role: 'user', content: `Build ${marker}` }])}, ${new Date().toISOString()},
          ${json({ note: marker })}, ${owner.id}, 'edit')`;
      await sql`
        insert into team_project_members (project_id, user_id, role) values (${b.projectId}, ${b.memberId}, 'editor')`;
      await sql`insert into team_presence (project_id, user_id) values (${b.projectId}, ${b.memberId})`;

      for (const messageId of ['', 'm1']) {
        await sql`
          insert into team_project_snapshots (chat_id, message_id, snapshot) values (${b.projectId}, ${messageId},
            ${json({ chatIndex: 'm1', files: { '/home/project/README.md': { type: 'file', content: marker, isBinary: false } } })})`;
      }

      await sql`
        insert into team_data_checkpoints (project_id, message_id, users, records, user_count, record_count)
        values (${b.projectId}, 'm1', ${json([{ email: b.appUserEmail, name: marker }])}, ${json([{ data: marker }])}, 1, 1)`;

      [{ id: b.itemId }] = await sql<{ id: string }[]>`
        insert into team_library (kind, name, description, instructions, tags, visibility, created_by, updated_by)
        values ('skill', ${`Skill ${marker}`}, ${marker}, ${marker}, ${[marker]}, 'team', ${owner.id}, ${owner.id})
        returning id`;
      await sql`insert into team_project_library (project_id, item_id) values (${b.projectId}, ${b.itemId})`;

      [{ id: b.appId }] = await sql<{ id: string }[]>`
        insert into studio_apps (project_id, slug, name, created_by, remixable, summary, share_token)
        values (${b.projectId}, ${b.slug}, ${`App ${marker}`}, ${owner.id}, false, ${marker}, ${b.shareToken})
        returning id`;
      [{ id: b.releaseId }] = await sql<{ id: string }[]>`
        insert into studio_app_releases (app_id, number, note, file_count, total_bytes, created_by)
        values (${b.appId}, 1, ${marker}, 1, 10, ${owner.id}) returning id`;
      await sql`
        insert into studio_app_files (release_id, path, content_type, content)
        values (${b.releaseId}, 'index.html', 'text/html', ${Buffer.from(`<h1>${marker}</h1>`)})`;

      for (const appEnv of ['dev', 'prod']) {
        await sql`insert into studio_app_envs (app_id, env, release_id) values (${b.appId}, ${appEnv}, ${b.releaseId})`;
      }

      await sql`
        insert into studio_app_backends (app_id, config)
        values (${b.appId}, ${json({ collections: { notes: { fields: { text: 'string' } } }, note: marker })})`;
      [{ id: b.appUserId }] = await sql<{ id: string }[]>`
        insert into app_users (app_id, env, email, name, password_hash, role)
        values (${b.appId}, 'prod', ${b.appUserEmail}, ${marker}, 'x', 'user') returning id`;
      [{ id: b.appRecordId }] = await sql<{ id: string }[]>`
        insert into app_records (app_id, env, collection, owner_id, data)
        values (${b.appId}, 'prod', 'notes', ${b.appUserId}, ${json({ text: marker })}) returning id`;

      [{ id: b.sessionId }] = await sql<{ id: string }[]>`
        insert into team_sessions (token_hash, user_id, expires_at, ip, user_agent)
        values (${b.sessionHash}, ${owner.id}, now() + interval '1 day', '198.51.100.9', ${marker}) returning id`;
      await sql`
        insert into team_invites (token_hash, email, role, created_by, expires_at)
        values (${b.inviteHash}, ${b.inviteEmail}, 'member', ${owner.id}, now() + interval '1 day')`;
      await sql`
        insert into team_password_resets (token_hash, user_id, created_by, expires_at)
        values (${b.resetHash}, ${b.memberId}, ${owner.id}, now() + interval '1 day')`;
      await sql`
        insert into team_identities (provider, subject, user_id, email)
        values ('github', ${b.identitySubject}, ${owner.id}, ${owner.email})`;

      await sql`
        insert into team_audit (actor_id, actor_email, action, target, detail)
        values (${owner.id}, ${owner.email}, 'project.share', ${marker}, ${json({ marker })})`;
      await sql`
        insert into ai_usage (user_id, project, model, provider, task, input, output, usd)
        values (${owner.id}, ${b.projectId}, 'claude-sonnet-4-5', 'Anthropic', 'build', 1000, 1000, 1.25)`;
      await sql`
        insert into email_outbox (kind, to_address, subject, body_text, dedupe_key)
        values ('test', ${owner.email}, ${marker}, ${marker}, ${`b-${r}`})`;
      await sql`insert into devr_error_log (source, message) values ('spec', ${marker})`;
      await sql`
        insert into workspace_settings (name, value_encrypted, hint, updated_by)
        values ('ANTHROPIC_API_KEY', ${marker}, ${marker.slice(-6)}, ${owner.id})`;
      await sql`
        insert into member_ai_keys (user_id, provider, value_encrypted, hint)
        values (${owner.id}, 'Anthropic', ${marker}, ${marker.slice(-6)})`;
      await sql`
        insert into project_infra (project_id, slug, status, repo_url, live_url, last_error, created_by)
        values (${b.projectId}, ${b.slug}, 'live', ${`https://example.test/${marker}`},
          ${`https://${b.slug}.example.test`}, ${marker}, ${owner.id})`;

      if (CLOUD_PRESENT) {
        await sql`
          insert into billing_accounts (org_id, stripe_customer_id, subscription_id, price_lookup_key, status, notice)
          values (${orgId}, ${b.stripeCustomer}, ${`sub_b${r}`}, 'devr_pro_25_monthly', 'active', ${marker})`;
        await sql`
          insert into credit_ledger (org_id, user_id, kind, bucket, amount_micro, source, note)
          values (${orgId}, ${owner.id}, 'grant', 'plan', 5000000, 'spec', ${marker})`;
      }
    },
    orgId,
  );

  // A real sealed secret, written the way the Studio writes it.
  await withOrg(env, orgId, (sql) =>
    setProjectSecret(
      sql,
      env,
      owner,
      { project: b.projectId, env: 'dev', name: b.secretName, value: marker },
      {
        ip: IP,
        userAgent: '',
      },
    ),
  );

  return b;
}

/** Everything of B that A must never see. */
function secretsOf(b: OrgB): string[] {
  return Object.values(b).filter((value): value is string => typeof value === 'string');
}

/** The checks for one answer; a value the request itself sent may come back. */
function problemsWith(item: Case, outcome: Outcome, b: OrgB): string[] {
  const label = `${item.call} ${item.method ?? (item.call === 'loader' ? 'GET' : 'POST')} ${item.url}`;
  const sent = `${item.url} ${serialize(item.params ?? {})} ${serialize(item.json ?? null)} ${serialize(item.form ?? {})}`;
  const problems: string[] = [];

  if (outcome.status === 'threw') {
    problems.push(`${label}: threw ${outcome.text.split('\n')[0]}`);
  } else if (outcome.status >= 500 && !item.serverError) {
    problems.push(`${label}: answered ${outcome.status}`);
  }

  if (outcome.text.includes(b.marker)) {
    problems.push(`${label}: answered ${outcome.status} with B's marker`);
  }

  for (const value of secretsOf(b)) {
    if (value !== b.marker && !sent.includes(value) && outcome.text.includes(value)) {
      const name = Object.entries(b).find(([, item]) => item === value)?.[0];
      problems.push(`${label}: answered ${outcome.status} with B's ${name}`);
    }
  }

  return problems;
}

/* ---------- the run ---------- */

describe.skipIf(!url)('no route shows or changes another organization’s data (Postgres)', () => {
  let userA: TeamUser;
  let b: OrgB;
  let baseline: RowSet;

  const allowedInB = new Set<string>();
  const outbound: string[] = [];
  const statuses: Record<string, (number | 'threw')[]> = {};

  beforeAll(async () => {
    // Nothing leaves this machine: a route that reaches for the network gets an error, and what it sent is kept.
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      const target = input instanceof Request ? input.url : String(input);

      const sent =
        typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : '';
      outbound.push(`${target}\n${headersText(new Headers(init?.headers))}\n${sent}`);

      throw new TypeError(`Network is off in this spec (${target})`);
    });

    await withSchemaOwner(env, async () => undefined);

    if (CLOUD_PRESENT) {
      const store = '../../../cloud/.server/pg-store';

      const billing = (await import(/* @vite-ignore */ store)) as {
        withBillingSql: (env: unknown, fn: (sql: Sql) => Promise<unknown>) => Promise<unknown>;
      };
      await asSystem('migrations', () => billing.withBillingSql(env, async () => undefined));
    }

    await removeSpecOrganizations();

    userA = await createOrg(OWNER_A, 'Owner A', 'Routes A');

    // A has a plan and credits, so AI routes get past billing to the part that reads project and library data.
    if (CLOUD_PRESENT) {
      await ownerSql(
        env,
        async (sql) => {
          await sql`
            insert into billing_accounts (org_id, subscription_id, price_lookup_key, status)
            values (${userA.orgId as string}, 'sub_routes_a', 'devr_pro_25_monthly', 'active')`;
          await sql`
            insert into credit_ledger (org_id, user_id, kind, bucket, amount_micro, source)
            values (${userA.orgId as string}, ${userA.id}, 'grant', 'plan', 25000000, 'spec')`;
        },
        userA.orgId,
      );
    }

    b = await seedOrgB(await createOrg(OWNER_B, 'Owner B', 'Routes B'));
    baseline = await rowsOf(b.orgId);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await removeSpecOrganizations();
  });

  it('seeded organization B with real data in every kind of table', () => {
    const filled = [...baseline].filter(([, rows]) => rows.size > 0).map(([table]) => table);

    for (const table of [
      'organizations',
      'team_users',
      'team_projects',
      'team_project_snapshots',
      'team_project_secrets',
      'team_library',
      'studio_apps',
      'app_users',
      'app_records',
      'ai_usage',
      'team_audit',
      'email_outbox',
      ...(CLOUD_PRESENT ? ['billing_accounts', 'credit_ledger'] : []),
    ]) {
      expect(filled).toContain(table);
    }
  });

  it('shows B’s app to anyone with its real share link (public by design; proves the marker check sees B)', async () => {
    const module = await loadRoute('routes/share.$token.tsx');
    const outcome = await call(module, get(`/share/${b.shareToken}`, { token: b.shareToken }), userA, []);

    expect(outcome.status).toBe(200);
    expect(outcome.text).toContain(b.marker);
  });

  for (const file of ROUTE_FILES) {
    const coverage = COVERAGE[file];

    if (!coverage || 'exempt' in coverage) {
      continue;
    }

    it(`${file}: shows and changes nothing of organization B`, async () => {
      const module = await loadRoute(file);
      const cases = coverage.cases(b);
      const pending: Promise<unknown>[] = [];
      const before = await rowsOf(b.orgId);
      const problems: string[] = [];

      for (const item of cases) {
        outbound.length = 0;

        const outcome = await call(module, item, userA, pending);
        (statuses[file] ??= []).push(outcome.status);
        problems.push(...problemsWith(item, outcome, b));

        // Whatever the route tried to send elsewhere (a model, Stripe, GitHub) is checked the same way.
        await Promise.all(pending);
        problems.push(
          ...outbound.flatMap((text) =>
            problemsWith(item, { status: 200, text }, b).map((problem) => `${problem} (sent upstream)`),
          ),
        );
      }

      await Promise.all(pending);

      const allowed = new Set(cases.flatMap((item) => item.writesToB ?? []).map((write) => write.table));
      allowed.forEach((table) => allowedInB.add(table));

      for (const change of changesBetween(before, await rowsOf(b.orgId))) {
        if (change.removed > 0 || !allowed.has(change.table)) {
          problems.push(
            `changed B's ${change.table}: ${change.added} rows added, ${change.removed} changed or removed`,
          );
        }
      }

      expect(problems).toEqual([]);
    }, 60_000);
  }

  it('left every row B had exactly as it was', async () => {
    const changes = changesBetween(baseline, await rowsOf(b.orgId));

    expect(changes.filter((change) => change.removed > 0 || !allowedInB.has(change.table))).toEqual([]);
    expect(Object.keys(statuses).length).toBe(Object.values(COVERAGE).filter((coverage) => 'cases' in coverage).length);
  });
});
