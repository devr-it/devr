import { InfraError } from '~/lib/.server/infra/errors';
import { GitHubClient, tokenAuth } from '~/lib/.server/infra/github';
import type { HttpTransport } from '~/lib/.server/infra/http';
import { DATABASE_TEMPLATES } from '~/lib/.server/infra/provision';
import { RailwayProvider } from '~/lib/.server/infra/railway';
import {
  connectionInfo,
  CONNECTIONS,
  PROVIDERS,
  providerInfo,
  validateGithubConfig,
  type CodeProviderId,
  type ComputeProviderId,
  type ConnectionId,
  type ConnectionInfo,
  type DatabaseProviderId,
  type FilesProviderId,
  type GithubCodeConfig,
  type ProviderInfo,
  type Slot,
  type Stack,
  type TestCheck,
  type TestConnectionResult,
  type ValidationResult,
} from '~/lib/team/hosting';

/*
 * Provider interfaces for "Where your apps go". One interface per slot kind,
 * plus connections (credentials). Stage 1 implements GitHub (code), the
 * Devr app host and Railway (compute), Devr and Railway Postgres
 * (database) and Devr (files). Every other provider is a typed stub that
 * says "coming soon" and does nothing, so Stage 2 adds an implementation here
 * and flips it on in WORKING_PROVIDERS (app/lib/team/hosting.ts).
 *
 * Publishing itself is wired in service.ts (it needs the database and the
 * signed-in person); providers here say what to do and talk to the outside.
 */

export class ComingSoonError extends Error {
  constructor(label: string) {
    super(`${label} is coming soon. Pick another option for now.`);
    this.name = 'ComingSoonError';
  }
}

interface BaseProvider<S extends Slot> {
  readonly slot: S;
  readonly id: Stack[S];
  readonly label: string;
  readonly comingSoon: boolean;

  /** Connections that must be in place before it can be used. */
  readonly needs: ConnectionId[];
  describe(): ProviderInfo;
}

/** What Publish asks of the compute and code providers. */
export type PublishStep =
  | { kind: 'client-build' } // the browser builds the app and uploads it to the app host (unchanged flow)
  | { kind: 'job'; job: 'provision-or-publish' | 'github-export' };

export interface CodeProvider extends BaseProvider<'code'> {
  /** How a publish saves the code (null: it isn't kept outside Devr). */
  publishStep(): PublishStep | null;
}

export interface ComputeProvider extends BaseProvider<'compute'> {
  publishStep(): PublishStep;
}

/** How an app reaches its database, per environment. Each app always gets its own. */
export interface DatabaseBinding {
  /** 'builtin': Devr's backend API, no connection string. 'url': DATABASE_URL and friends. */
  kind: 'builtin' | 'url';

  /** Variables injected into the app (for 'url', DATABASE_URL). Values may be provider references. */
  variables: Record<string, string>;

  /** How it is kept separate from other apps, in plain words. */
  isolation: string;
}

export interface DatabaseProvider extends BaseProvider<'database'> {
  createForApp(appId: string, environment: 'production' | 'dev'): Promise<DatabaseBinding>;
}

export interface FilesProvider extends BaseProvider<'files'> {
  /** Where an app's uploads go, in plain words. */
  storageFor(appId: string): Promise<{ where: string }>;
}

export interface ConnectionTestInput {
  /** Workspace keys: typed in the form, else saved, else from the environment. */
  secrets: Record<string, string>;

  /** For GitHub: where the code goes (checked too). */
  github?: unknown;
  transport?: HttpTransport;
}

export interface ConnectionProvider {
  readonly id: ConnectionId;
  readonly label: string;
  readonly comingSoon: boolean;
  readonly keys: string[];
  describe(): ConnectionInfo;
  validateConfig(input: unknown): ValidationResult<unknown>;
  testConnection(input: ConnectionTestInput): Promise<TestConnectionResult>;
}

/* ---------- helpers ---------- */

function base<S extends Slot>(slot: S, id: Stack[S]) {
  const info = providerInfo(slot, id);

  return {
    slot,
    id,
    label: info.label,
    comingSoon: info.comingSoon,
    needs: info.needs,
    describe: () => info,
  };
}

function result(checks: TestCheck[], success: string): TestConnectionResult {
  const failed = checks.find((check) => !check.ok);

  return { ok: !failed, message: failed ? failed.detail : success, checks };
}

function plain(error: unknown, fallback: string): string {
  return error instanceof InfraError ? error.message : fallback;
}

/* ---------- code ---------- */

const codeProviders: Record<CodeProviderId, CodeProvider> = {
  none: { ...base('code', 'none'), publishStep: () => null },
  github: { ...base('code', 'github'), publishStep: () => ({ kind: 'job', job: 'github-export' }) },
};

/* ---------- compute ---------- */

function comingSoonCompute(id: ComputeProviderId): ComputeProvider {
  const provider = base('compute', id);

  return {
    ...provider,
    publishStep: () => {
      throw new ComingSoonError(provider.label);
    },
  };
}

const computeProviders: Record<ComputeProviderId, ComputeProvider> = {
  devr: { ...base('compute', 'devr'), publishStep: () => ({ kind: 'client-build' }) },
  railway: { ...base('compute', 'railway'), publishStep: () => ({ kind: 'job', job: 'provision-or-publish' }) },
  vercel: comingSoonCompute('vercel'),
  netlify: comingSoonCompute('netlify'),
  'cloud-run': comingSoonCompute('cloud-run'),
  'azure-container-apps': comingSoonCompute('azure-container-apps'),
  'aws-app-runner': comingSoonCompute('aws-app-runner'),
  render: comingSoonCompute('render'),
  fly: comingSoonCompute('fly'),
  dokploy: comingSoonCompute('dokploy'),
  coolify: comingSoonCompute('coolify'),
};

/* ---------- database ---------- */

function comingSoonDatabase(id: DatabaseProviderId): DatabaseProvider {
  const provider = base('database', id);

  return {
    ...provider,
    createForApp: async () => {
      throw new ComingSoonError(provider.label);
    },
  };
}

function railwayDatabase(
  id: DatabaseProviderId,
  kind: keyof typeof DATABASE_TEMPLATES,
  name: string,
): DatabaseProvider {
  return {
    ...base('database', id),
    createForApp: async () => ({
      kind: 'url',
      variables: { ...DATABASE_TEMPLATES[kind].appVariables },
      isolation: `Its own ${name} database in its own Railway project, one for Test and one for Live.`,
    }),
  };
}

const databaseProviders: Record<DatabaseProviderId, DatabaseProvider> = {
  devr: {
    ...base('database', 'devr'),
    createForApp: async (appId) => ({
      kind: 'builtin',
      variables: {},
      isolation: `Its own data space in Devr (app ${appId}), separate for Test and Live.`,
    }),
  },

  /*
   * Each app gets its own Railway project with its own database service and
   * disk in each environment (created by the provision job, from the stack's
   * database kind). The app gets a Railway reference, resolved by Railway at
   * deploy time.
   */
  'railway-postgres': railwayDatabase('railway-postgres', 'postgres', 'Postgres'),
  'railway-mysql': railwayDatabase('railway-mysql', 'mysql', 'MySQL'),
  'railway-mongo': railwayDatabase('railway-mongo', 'mongo', 'MongoDB'),
  supabase: comingSoonDatabase('supabase'),
  neon: comingSoonDatabase('neon'),
  'mongodb-atlas': comingSoonDatabase('mongodb-atlas'),
  'cloud-sql': comingSoonDatabase('cloud-sql'),
  'azure-postgres': comingSoonDatabase('azure-postgres'),
  'aws-rds': comingSoonDatabase('aws-rds'),
  'render-postgres': comingSoonDatabase('render-postgres'),
  'fly-postgres': comingSoonDatabase('fly-postgres'),
  'dokploy-database': comingSoonDatabase('dokploy-database'),
  'coolify-database': comingSoonDatabase('coolify-database'),
};

/* ---------- files ---------- */

function comingSoonFiles(id: FilesProviderId): FilesProvider {
  const provider = base('files', id);

  return {
    ...provider,
    storageFor: async () => {
      throw new ComingSoonError(provider.label);
    },
  };
}

const filesProviders: Record<FilesProviderId, FilesProvider> = {
  devr: { ...base('files', 'devr'), storageFor: async () => ({ where: 'Stored with the app in Devr.' }) },
  s3: comingSoonFiles('s3'),
  r2: comingSoonFiles('r2'),
  gcs: comingSoonFiles('gcs'),
  'azure-blob': comingSoonFiles('azure-blob'),
  'supabase-storage': comingSoonFiles('supabase-storage'),
};

export function codeProvider(id: CodeProviderId): CodeProvider {
  return codeProviders[id];
}

export function computeProvider(id: ComputeProviderId): ComputeProvider {
  return computeProviders[id];
}

export function databaseProvider(id: DatabaseProviderId): DatabaseProvider {
  return databaseProviders[id];
}

export function filesProvider(id: FilesProviderId): FilesProvider {
  return filesProviders[id];
}

/* ---------- connections ---------- */

export async function testGithub(
  token: string,
  configInput: unknown,
  transport?: HttpTransport,
): Promise<TestConnectionResult> {
  if (!token) {
    return result(
      [{ label: 'Token', ok: false, detail: 'There’s no GitHub token yet. Paste one in step 2 first.' }],
      '',
    );
  }

  const checks: TestCheck[] = [];
  const github = new GitHubClient({ auth: tokenAuth(token), transport, timeoutMs: 10_000 });

  let login: string;

  try {
    const me = await github.whoAmI();
    login = me.login;

    if (me.scopes !== null && !me.scopes.includes('repo')) {
      checks.push({
        label: 'Token',
        ok: false,
        detail: `GitHub accepted the token (account ${login}), but it is missing the “repo” access. Create a new one with the link in step 1.`,
      });

      return result(checks, '');
    }

    checks.push({ label: 'Token', ok: true, detail: `GitHub accepted the token (account ${login}).` });
  } catch (error) {
    checks.push({ label: 'Token', ok: false, detail: plain(error, 'Couldn’t reach GitHub. Try again in a minute.') });

    return result(checks, '');
  }

  if (configInput === undefined) {
    return result(checks, `It works. Connected to GitHub as ${login}.`);
  }

  const validated = validateGithubConfig(configInput);

  if (!validated.ok) {
    checks.push({ label: 'Where the code goes', ok: false, detail: Object.values(validated.errors)[0] });
    return result(checks, '');
  }

  const config: GithubCodeConfig = validated.config;
  const owner = config.ownerKind === 'user' ? config.owner || login : config.owner;

  try {
    if (config.ownerKind === 'org') {
      const found = await github.orgExists(owner);
      checks.push(
        found
          ? { label: 'Organization', ok: true, detail: `Found the organization ${owner}.` }
          : {
              label: 'Organization',
              ok: false,
              detail: `Can’t find the organization “${owner}”, or the token can’t see it. Check the name, or ask an owner of the organization to approve the token.`,
            },
      );
    }

    if (config.layout === 'one-repo' && checks.every((check) => check.ok)) {
      const repo = await github.getRepo(owner, config.repo);

      if (!repo) {
        checks.push({
          label: 'Repository',
          ok: false,
          detail: `Can’t find ${owner}/${config.repo}. Create it on GitHub first (with at least one file), or check the name.`,
        });
      } else if (repo.canPush === false || repo.archived) {
        checks.push({
          label: 'Repository',
          ok: false,
          detail: repo.archived
            ? `${repo.fullName} is archived, so nothing can be saved to it.`
            : `The token can see ${repo.fullName} but isn’t allowed to save to it.`,
        });
      } else {
        const branch = await github.branchSha(owner, config.repo, config.branch);
        checks.push({
          label: 'Repository',
          ok: true,
          detail: branch
            ? `Devr can save to ${repo.fullName} on ${config.branch}.`
            : `Devr can save to ${repo.fullName}. The ${config.branch} branch will be created on the first publish.`,
        });
      }
    }
  } catch (error) {
    checks.push({ label: 'GitHub', ok: false, detail: plain(error, 'Couldn’t reach GitHub. Try again in a minute.') });
  }

  return result(checks, `It works. Devr can save code to GitHub as ${login}.`);
}

export async function testRailway(
  secrets: Record<string, string>,
  transport?: HttpTransport,
): Promise<TestConnectionResult> {
  const token = secrets.RAILWAY_API_TOKEN ?? '';
  const workspaceId = secrets.RAILWAY_WORKSPACE_ID ?? '';
  const checks: TestCheck[] = [];

  if (!token || !workspaceId) {
    checks.push({
      label: 'Token and workspace',
      ok: false,
      detail: !token
        ? 'There’s no Railway token yet. Paste one in step 1 first.'
        : 'There’s no workspace ID yet. Paste it in step 2 first.',
    });

    return result(checks, '');
  }

  try {
    const railway = new RailwayProvider({ token, workspaceId, transport, timeoutMs: 10_000, retries: 0 });

    // Lists the workspace's projects: proves the token works and can reach this workspace. Creates nothing.
    await railway.findProject('devr-connection-check');
    checks.push({ label: 'Railway', ok: true, detail: 'Railway accepted the token and can open the workspace.' });
  } catch (error) {
    checks.push({
      label: 'Railway',
      ok: false,
      detail:
        error instanceof InfraError && error.code === 'configuration'
          ? 'Railway didn’t accept this token for that workspace. Check that the token was made for this workspace and the ID is copied fully.'
          : plain(error, 'Couldn’t reach Railway. Try again in a minute.'),
    });

    return result(checks, '');
  }

  checks.push(
    secrets.GITHUB_TOKEN
      ? { label: 'GitHub', ok: true, detail: 'GitHub is connected too, so Railway can build from it.' }
      : {
          label: 'GitHub',
          ok: false,
          detail: 'Railway works. Connect GitHub as well: Railway builds each app from its GitHub repository.',
        },
  );

  return result(checks, 'It works. Apps can run on your Railway workspace.');
}

function comingSoonConnection(info: ConnectionInfo): ConnectionProvider {
  return {
    id: info.id,
    label: info.label,
    comingSoon: true,
    keys: [],
    describe: () => info,
    validateConfig: () => ({ ok: false, errors: { connection: `${info.label} is coming soon.` } }),
    testConnection: async () => ({ ok: false, message: `${info.label} is coming soon.`, checks: [] }),
  };
}

const connectionProviders: Record<ConnectionId, ConnectionProvider> = Object.fromEntries(
  CONNECTIONS.map((info) => [info.id, comingSoonConnection(info)]),
) as Record<ConnectionId, ConnectionProvider>;

connectionProviders.github = {
  id: 'github',
  label: 'GitHub',
  comingSoon: false,
  keys: connectionInfo('github').keys,
  describe: () => connectionInfo('github'),
  validateConfig: validateGithubConfig,
  testConnection: (input) => testGithub(input.secrets.GITHUB_TOKEN ?? '', input.github, input.transport),
};

connectionProviders.railway = {
  id: 'railway',
  label: 'Railway',
  comingSoon: false,
  keys: connectionInfo('railway').keys,
  describe: () => connectionInfo('railway'),
  validateConfig: () => ({ ok: true, config: {} }),
  testConnection: (input) => testRailway(input.secrets, input.transport),
};

export function connectionProvider(id: ConnectionId): ConnectionProvider {
  return connectionProviders[id];
}

/** Every provider of every slot, for listing. */
export const ALL_PROVIDERS = PROVIDERS;
