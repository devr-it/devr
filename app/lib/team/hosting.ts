// @unocss-include
/*
 * "Where your apps go": each app has a stack of four independent slots, each
 * filled by a provider:
 *
 *   code      where the source code is kept     none | GitHub
 *   compute   where the app runs                Devr app host | Railway
 *   database  where its data lives              Devr built-in | Railway Postgres, MySQL, MongoDB
 *   files     where uploaded files live         Devr built-in (stored with the app)
 *
 * Other providers are listed as "coming soon" and do nothing. A Connection
 * (credentials for a provider, workspace-level, encrypted, tested) is separate
 * from choosing a provider for a slot. The workspace either lets Devr
 * pick each app's stack ("Pick for me", the default: see stack-advice.ts and
 * the capability catalogue in stack-catalogue.ts) or uses a fixed default
 * stack (presets make it one click); each app can choose differently.
 *
 * Shared by the Studio, the browser and the worker (Node type stripping), so
 * this file has no imports and uses erasable TypeScript only. Secrets never
 * live here: they are workspace keys.
 */

/* ---------- slots and providers ---------- */

export const SLOTS = ['code', 'compute', 'database', 'files'] as const;

export type Slot = (typeof SLOTS)[number];

export const CODE_PROVIDERS = ['none', 'github'] as const;
export const COMPUTE_PROVIDERS = [
  'devr',
  'railway',
  'vercel',
  'netlify',
  'cloud-run',
  'azure-container-apps',
  'aws-app-runner',
  'render',
  'fly',
  'dokploy',
  'coolify',
] as const;
export const DATABASE_PROVIDERS = [
  'devr',
  'railway-postgres',
  'railway-mysql',
  'railway-mongo',
  'supabase',
  'neon',
  'mongodb-atlas',
  'cloud-sql',
  'azure-postgres',
  'aws-rds',
  'render-postgres',
  'fly-postgres',
  'dokploy-database',
  'coolify-database',
] as const;
export const FILES_PROVIDERS = ['devr', 's3', 'r2', 'gcs', 'azure-blob', 'supabase-storage'] as const;

export type CodeProviderId = (typeof CODE_PROVIDERS)[number];
export type ComputeProviderId = (typeof COMPUTE_PROVIDERS)[number];
export type DatabaseProviderId = (typeof DATABASE_PROVIDERS)[number];
export type FilesProviderId = (typeof FILES_PROVIDERS)[number];

export interface Stack {
  code: CodeProviderId;
  compute: ComputeProviderId;
  database: DatabaseProviderId;
  files: FilesProviderId;
}

export type StackOverride = Partial<Stack>;

export const SLOT_PROVIDERS: { [K in Slot]: readonly Stack[K][] } = {
  code: CODE_PROVIDERS,
  compute: COMPUTE_PROVIDERS,
  database: DATABASE_PROVIDERS,
  files: FILES_PROVIDERS,
};

/** What Stage 1 really does. Everything else is shown as coming soon. */
export const WORKING_PROVIDERS: { [K in Slot]: readonly Stack[K][] } = {
  code: ['none', 'github'],
  compute: ['devr', 'railway'],
  database: ['devr', 'railway-postgres', 'railway-mysql', 'railway-mongo'],
  files: ['devr'],
};

/** Databases Railway runs next to the app, in the same Railway project. */
export const RAILWAY_DATABASES = ['railway-postgres', 'railway-mysql', 'railway-mongo'] as const;

/** The database the Railway setup creates for a stack (project_infra.db_kind). */
export function railwayDatabaseKind(stack: Pick<Stack, 'database'>): 'postgres' | 'mysql' | 'mongo' {
  return stack.database === 'railway-mysql' ? 'mysql' : stack.database === 'railway-mongo' ? 'mongo' : 'postgres';
}

export const DEFAULT_STACK: Stack = { code: 'none', compute: 'devr', database: 'devr', files: 'devr' };

export function isSlot(value: unknown): value is Slot {
  return typeof value === 'string' && (SLOTS as readonly string[]).includes(value);
}

export function isProviderFor<K extends Slot>(slot: K, value: unknown): value is Stack[K] {
  return typeof value === 'string' && (SLOT_PROVIDERS[slot] as readonly string[]).includes(value);
}

export function isWorkingProvider<K extends Slot>(slot: K, value: unknown): value is Stack[K] {
  return typeof value === 'string' && (WORKING_PROVIDERS[slot] as readonly string[]).includes(value);
}

/* ---------- connections (credentials) ---------- */

export const CONNECTION_IDS = [
  'github',
  'railway',
  'vercel',
  'netlify',
  'google-cloud',
  'azure',
  'aws',
  'render',
  'fly',
  'supabase',
  'neon',
  'mongodb-atlas',
  'cloudflare',
  'dokploy',
  'coolify',
] as const;

export type ConnectionId = (typeof CONNECTION_IDS)[number];

export const WORKING_CONNECTIONS = ['github', 'railway'] as const;

export type WorkingConnectionId = (typeof WORKING_CONNECTIONS)[number];

export function isConnectionId(value: unknown): value is ConnectionId {
  return typeof value === 'string' && (CONNECTION_IDS as readonly string[]).includes(value);
}

export function isWorkingConnection(value: unknown): value is WorkingConnectionId {
  return typeof value === 'string' && (WORKING_CONNECTIONS as readonly string[]).includes(value);
}

export interface GuideLink {
  href: string;
  label: string;
}

export interface GuideStep {
  title: string;
  body: string;
  link?: GuideLink;

  /** Short facts to tick off (for example the access a token needs). */
  checklist?: string[];

  /** Workspace keys typed in at this step (saved encrypted). */
  keys?: string[];

  /** Shows the code destination settings (GitHub) at this step. */
  codeSettings?: boolean;
}

export interface ConnectionInfo {
  id: ConnectionId;
  label: string;
  icon: string;

  /** One plain line: what connecting it allows. */
  summary: string;
  comingSoon: boolean;

  /** Workspace keys that must be set for it to count as connected. */
  keys: string[];
  steps: GuideStep[];
}

export const GITHUB_TOKEN_LINK = 'https://github.com/settings/tokens/new?scopes=repo&description=Devr';
export const RAILWAY_TOKEN_LINK = 'https://railway.com/account/tokens';
export const RAILWAY_GITHUB_APP_LINK = 'https://github.com/apps/railway-app/installations/new';

const soonConnection = (
  id: ConnectionId,
  label: string,
  icon: string,
  summary: string,
  planned: Pick<ConnectionInfo, 'keys' | 'steps'> = { keys: [], steps: [] },
): ConnectionInfo => ({
  id,
  label,
  icon,
  summary,
  comingSoon: true,
  ...planned,
});

/** Self-hosted platforms (Dokploy, Coolify): the team's own server, reached with its address and an API token. */
const selfHostedPlan = (label: string, prefix: string, tokenWhere: string): Pick<ConnectionInfo, 'keys' | 'steps'> => ({
  keys: [`${prefix}_URL`, `${prefix}_API_TOKEN`],
  steps: [
    {
      title: `Copy your ${label} address`,
      body: `The address you open ${label} at, for example https://${label.toLowerCase()}.yourcompany.com.`,
      keys: [`${prefix}_URL`],
    },
    {
      title: 'Create an API token',
      body: `In ${label}, open ${tokenWhere} and create a token for Devr.`,
      keys: [`${prefix}_API_TOKEN`],
    },
  ],
});

export const CONNECTIONS: ConnectionInfo[] = [
  {
    id: 'github',
    label: 'GitHub',
    icon: 'i-ph:github-logo',
    summary: 'Keeps a copy of each app’s code in your GitHub. Code only: GitHub doesn’t run apps.',
    comingSoon: false,
    keys: ['GITHUB_TOKEN'],
    steps: [
      {
        title: 'Create a GitHub token',
        body: 'Sign in to GitHub with the account that should own the code, then create a token. The link fills in the access for you: give it a name, pick an expiry date and press “Generate token”.',
        link: { href: GITHUB_TOKEN_LINK, label: 'Open github.com/settings/tokens/new' },
        checklist: [
          'Access needed: “repo” (create repositories and save code)',
          'Fine-grained token instead? Give it Contents: Read and write, and Administration: Read and write',
          'Saving to an organization? It may need to approve the token first',
        ],
      },
      {
        title: 'Paste the token',
        body: 'Copy the token GitHub shows (it starts with ghp_ or github_pat_) and paste it here. It is stored encrypted and never shown again.',
        keys: ['GITHUB_TOKEN'],
      },
      {
        title: 'Choose where the code goes',
        body: 'An organization or your own account; one repository per app, or one shared repository with a folder per app.',
        codeSettings: true,
      },
    ],
  },
  {
    id: 'railway',
    label: 'Railway',
    icon: 'i-ph:train-simple',
    summary: 'Runs apps and their Postgres databases on your own Railway account.',
    comingSoon: false,
    keys: ['RAILWAY_API_TOKEN', 'RAILWAY_WORKSPACE_ID'],
    steps: [
      {
        title: 'Create a Railway token',
        body: 'Sign in to Railway, open Account Settings → Tokens and create a token. Under “Workspace”, choose the workspace your apps should go to.',
        link: { href: RAILWAY_TOKEN_LINK, label: 'Open railway.com/account/tokens' },
        keys: ['RAILWAY_API_TOKEN'],
      },
      {
        title: 'Copy your workspace ID',
        body: 'In Railway, switch to that workspace, open its Settings and copy the Workspace ID from the General tab.',
        link: { href: 'https://railway.com/workspace', label: 'Open your Railway workspace settings' },
        keys: ['RAILWAY_WORKSPACE_ID'],
      },
      {
        title: 'Connect GitHub too',
        body: 'Railway builds each app from its own private GitHub repository. Set up the GitHub connection, and optionally choose the organization for these repositories.',
        keys: ['DEVR_GITHUB_ORG'],
      },
      {
        title: 'Let Railway read the repositories',
        body: 'Install Railway’s GitHub app on the same organization or account, with access to all repositories, so new apps can deploy.',
        link: { href: RAILWAY_GITHUB_APP_LINK, label: 'Install the Railway GitHub app' },
      },
    ],
  },
  soonConnection('vercel', 'Vercel', 'i-ph:triangle', 'Run web apps on your Vercel account.'),
  soonConnection('netlify', 'Netlify', 'i-ph:globe', 'Run web apps on your Netlify account.'),
  soonConnection('google-cloud', 'Google Cloud', 'i-ph:cloud', 'Cloud Run, Cloud SQL and Cloud Storage.'),
  soonConnection('azure', 'Microsoft Azure', 'i-ph:cloud', 'Container Apps and Blob Storage.'),
  soonConnection('aws', 'Amazon Web Services', 'i-ph:cloud', 'App Runner and S3.'),
  soonConnection('render', 'Render', 'i-ph:cube', 'Run apps on your Render account.'),
  soonConnection('fly', 'Fly.io', 'i-ph:paper-plane-tilt', 'Run apps on your Fly.io account.'),
  soonConnection('supabase', 'Supabase', 'i-ph:lightning', 'Databases and file storage on Supabase.'),
  soonConnection('neon', 'Neon', 'i-ph:database', 'Postgres databases on Neon.'),
  soonConnection('mongodb-atlas', 'MongoDB Atlas', 'i-ph:leaf', 'MongoDB databases on Atlas.'),
  soonConnection('cloudflare', 'Cloudflare', 'i-ph:cloud', 'File storage on Cloudflare R2.'),
  soonConnection(
    'dokploy',
    'Dokploy',
    'i-ph:hard-drives',
    'Apps and databases on your own server, with Dokploy.',
    selfHostedPlan('Dokploy', 'DOKPLOY', 'Settings → Profile → API/CLI'),
  ),
  soonConnection(
    'coolify',
    'Coolify',
    'i-ph:hard-drives',
    'Apps and databases on your own server, with Coolify.',
    selfHostedPlan('Coolify', 'COOLIFY', 'Keys & Tokens → API tokens'),
  ),
];

export function connectionInfo(id: ConnectionId): ConnectionInfo {
  return CONNECTIONS.find((item) => item.id === id) ?? CONNECTIONS[0];
}

/* ---------- provider catalogue ---------- */

export interface ProviderInfo {
  slot: Slot;
  id: string;
  label: string;
  icon: string;

  /** One plain line. */
  summary: string;
  comingSoon: boolean;

  /** Connections it needs. */
  needs: ConnectionId[];
}

function provider(
  slot: Slot,
  id: string,
  label: string,
  icon: string,
  summary: string,
  needs: ConnectionId[] = [],
): ProviderInfo {
  return {
    slot,
    id,
    label,
    icon,
    summary,
    needs,
    comingSoon: !(WORKING_PROVIDERS[slot] as readonly string[]).includes(id),
  };
}

export const PROVIDERS: ProviderInfo[] = [
  provider('code', 'none', 'Not kept outside Devr', 'i-ph:minus-circle', 'The code stays in Devr only.'),
  provider('code', 'github', 'GitHub', 'i-ph:github-logo', 'Every publish saves the code to your GitHub.', ['github']),

  provider('compute', 'devr', 'Devr app host', 'i-ph:anchor-simple', 'A link right away. Nothing to set up.'),
  provider('compute', 'railway', 'Railway', 'i-ph:train-simple', 'Its own server on your Railway account.', [
    'railway',
    'github',
  ]),
  provider('compute', 'vercel', 'Vercel', 'i-ph:triangle', 'Web apps on your Vercel account.', ['vercel']),
  provider('compute', 'netlify', 'Netlify', 'i-ph:globe', 'Web apps on your Netlify account.', ['netlify']),
  provider('compute', 'cloud-run', 'Google Cloud Run', 'i-ph:cloud', 'Containers on Google Cloud.', ['google-cloud']),
  provider('compute', 'azure-container-apps', 'Azure Container Apps', 'i-ph:cloud', 'Containers on Azure.', ['azure']),
  provider('compute', 'aws-app-runner', 'AWS App Runner', 'i-ph:cloud', 'Containers on AWS.', ['aws']),
  provider('compute', 'render', 'Render', 'i-ph:cube', 'Apps on your Render account.', ['render']),
  provider('compute', 'fly', 'Fly.io', 'i-ph:paper-plane-tilt', 'Apps on your Fly.io account.', ['fly']),
  provider('compute', 'dokploy', 'Dokploy', 'i-ph:hard-drives', 'Apps on your own server, with Dokploy.', ['dokploy']),
  provider('compute', 'coolify', 'Coolify', 'i-ph:hard-drives', 'Apps on your own server, with Coolify.', ['coolify']),

  provider('database', 'devr', 'Devr built-in', 'i-ph:database', 'Users, roles and data, built in.'),
  provider(
    'database',
    'railway-postgres',
    'Railway Postgres',
    'i-ph:database',
    'A Postgres database of its own for each app.',
    ['railway'],
  ),
  provider('database', 'railway-mysql', 'Railway MySQL', 'i-ph:database', 'A MySQL database of its own for each app.', [
    'railway',
  ]),
  provider('database', 'railway-mongo', 'Railway MongoDB', 'i-ph:leaf', 'A MongoDB database of its own for each app.', [
    'railway',
  ]),
  provider('database', 'supabase', 'Supabase', 'i-ph:lightning', 'Postgres with sign-in and storage.', ['supabase']),
  provider('database', 'neon', 'Neon', 'i-ph:database', 'Postgres on Neon.', ['neon']),
  provider('database', 'mongodb-atlas', 'MongoDB Atlas', 'i-ph:leaf', 'MongoDB on Atlas.', ['mongodb-atlas']),
  provider('database', 'cloud-sql', 'Cloud SQL', 'i-ph:cloud', 'Managed databases on Google Cloud.', ['google-cloud']),
  provider('database', 'azure-postgres', 'Azure Database for PostgreSQL', 'i-ph:cloud', 'Postgres on Azure.', [
    'azure',
  ]),
  provider('database', 'aws-rds', 'Amazon RDS', 'i-ph:cloud', 'Managed databases on AWS.', ['aws']),
  provider('database', 'render-postgres', 'Render Postgres', 'i-ph:cube', 'Postgres on your Render account.', [
    'render',
  ]),
  provider('database', 'fly-postgres', 'Fly.io Postgres', 'i-ph:paper-plane-tilt', 'Postgres on your Fly.io account.', [
    'fly',
  ]),
  provider(
    'database',
    'dokploy-database',
    'Database on Dokploy',
    'i-ph:hard-drives',
    'A database on your own server.',
    ['dokploy'],
  ),
  provider(
    'database',
    'coolify-database',
    'Database on Coolify',
    'i-ph:hard-drives',
    'A database on your own server.',
    ['coolify'],
  ),

  provider('files', 'devr', 'Devr built-in', 'i-ph:folder-simple', 'Uploads are stored with the app.'),
  provider('files', 's3', 'Amazon S3', 'i-ph:cloud', 'Files in your S3 bucket.', ['aws']),
  provider('files', 'r2', 'Cloudflare R2', 'i-ph:cloud', 'Files in your R2 bucket.', ['cloudflare']),
  provider('files', 'gcs', 'Google Cloud Storage', 'i-ph:cloud', 'Files in your Cloud Storage bucket.', [
    'google-cloud',
  ]),
  provider('files', 'azure-blob', 'Azure Blob Storage', 'i-ph:cloud', 'Files in your Azure storage.', ['azure']),
  provider('files', 'supabase-storage', 'Supabase Storage', 'i-ph:lightning', 'Files in Supabase Storage.', [
    'supabase',
  ]),
];

export const SLOT_LABELS: Record<Slot, { label: string; question: string; icon: string }> = {
  code: { label: 'Code', question: 'Where the code is kept', icon: 'i-ph:code' },
  compute: { label: 'Runs on', question: 'Where the app runs', icon: 'i-ph:cpu' },
  database: { label: 'Database', question: 'Where its data lives', icon: 'i-ph:database' },
  files: { label: 'Files', question: 'Where uploaded files go', icon: 'i-ph:folder-simple' },
};

export function providerInfo(slot: Slot, id: string): ProviderInfo {
  return (
    PROVIDERS.find((item) => item.slot === slot && item.id === id) ??
    PROVIDERS.find((item) => item.slot === slot && item.id === DEFAULT_STACK[slot])!
  );
}

/* ---------- presets ---------- */

export interface StackPreset {
  id: string;
  label: string;
  summary: string;
  recommended?: boolean;
  stack: Stack;
}

export const PRESETS: StackPreset[] = [
  {
    id: 'simple',
    label: 'Simple',
    summary: 'Everything on Devr: a link right away, with sign-in, data and files built in. Nothing to set up.',
    stack: DEFAULT_STACK,
  },
  {
    id: 'devr-github',
    label: 'Devr, with code on GitHub',
    summary: 'Same as Simple, and every publish also saves the code to your GitHub.',
    stack: { ...DEFAULT_STACK, code: 'github' },
  },
  {
    id: 'railway',
    label: 'Your own cloud on Railway',
    summary: 'Code on GitHub; each app runs on Railway with its own Postgres database and disk.',
    stack: { code: 'github', compute: 'railway', database: 'railway-postgres', files: 'devr' },
  },
];

export function presetFor(stack: Stack): StackPreset | null {
  return PRESETS.find((preset) => SLOTS.every((slot) => preset.stack[slot] === stack[slot])) ?? null;
}

/* ---------- stacks: cleaning, merging, resolving ---------- */

/** A stored or submitted stack, with unknown values dropped (partial). */
export function cleanOverride(input: unknown): StackOverride {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const result: StackOverride = {};

  for (const slot of SLOTS) {
    if (isProviderFor(slot, raw[slot])) {
      (result as Record<Slot, string>)[slot] = raw[slot] as string;
    }
  }

  return result;
}

export function completeStack(input: unknown, base: Stack = DEFAULT_STACK): Stack {
  return { ...base, ...cleanOverride(input) };
}

export type StackSource = 'default' | 'legacy' | 'workspace' | 'environment';

export interface StackFacts {
  /** The workspace default saved in Settings. */
  workspaceStack?: unknown;

  /** DEVR_STACK_PRESET on the server (a preset id). */
  environmentPreset?: string | null;

  /** Railway and GitHub keys were both set before stacks existed (that meant own hosting). */
  legacyRailway?: boolean;

  /** The app's own choices, slot by slot. */
  projectOverride?: unknown;

  /** The app already has its own Railway hosting (switching the workspace never strands it). */
  hasOwnHosting?: boolean;
}

export function workspaceStack(facts: Pick<StackFacts, 'workspaceStack' | 'environmentPreset' | 'legacyRailway'>): {
  stack: Stack;
  source: StackSource;
} {
  const preset = PRESETS.find((item) => item.id === facts.environmentPreset);

  if (preset) {
    return { stack: { ...preset.stack }, source: 'environment' };
  }

  if (facts.workspaceStack && typeof facts.workspaceStack === 'object') {
    return { stack: completeStack(facts.workspaceStack), source: 'workspace' };
  }

  if (facts.legacyRailway) {
    return { stack: { ...PRESETS.find((item) => item.id === 'railway')!.stack }, source: 'legacy' };
  }

  return { stack: { ...DEFAULT_STACK }, source: 'default' };
}

export interface ResolvedStack {
  stack: Stack;

  /** Which slots the app chose itself. */
  overridden: Slot[];
  workspace: Stack;
  workspaceSource: StackSource;
}

/** The stack one app publishes with: the workspace default, with the app's own choices on top. */
export function resolveStack(facts: StackFacts): ResolvedStack {
  const base = workspaceStack(facts);
  const override = cleanOverride(facts.projectOverride);
  const stack: Stack = { ...base.stack, ...override };

  if (facts.hasOwnHosting && override.compute === undefined) {
    stack.compute = 'railway';

    if (override.database === undefined) {
      stack.database = 'railway-postgres';
    }

    if (override.code === undefined) {
      stack.code = 'github';
    }
  }

  return {
    stack,
    overridden: SLOTS.filter((slot) => override[slot] !== undefined),
    workspace: base.stack,
    workspaceSource: base.source,
  };
}

/* ---------- how a stack is chosen: Pick for me, or a fixed stack ---------- */

/** "pick": Devr picks each app's stack from what it needs (the default). "fixed": one default stack. */
export type StackStrategy = 'pick' | 'fixed';

/** With Pick for me: publish with the pick straight away ("auto"), or show it first for one click ("ask"). */
export type PickMode = 'auto' | 'ask';

export interface WorkspaceChoice {
  strategy: StackStrategy;
  mode: PickMode;
}

export const DEFAULT_CHOICE: WorkspaceChoice = { strategy: 'pick', mode: 'auto' };

export function isStrategy(value: unknown): value is StackStrategy {
  return value === 'pick' || value === 'fixed';
}

export function isPickMode(value: unknown): value is PickMode {
  return value === 'auto' || value === 'ask';
}

export function cleanChoice(input: unknown): Partial<WorkspaceChoice> {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;

  return {
    ...(isStrategy(raw.strategy) ? { strategy: raw.strategy } : {}),
    ...(isPickMode(raw.mode) ? { mode: raw.mode } : {}),
  };
}

/**
 * The workspace's way of choosing. A server preset or a default stack saved
 * before Pick for me existed (or Railway keys from before stacks) keep a fixed
 * stack, so nothing changes under anyone; a new workspace starts on Pick for me.
 */
export function workspaceChoice(facts: {
  saved?: unknown;
  savedStack?: unknown;
  environmentPreset?: string | null;
  legacyRailway?: boolean;
}): WorkspaceChoice {
  const saved = cleanChoice(facts.saved);
  const mode = saved.mode ?? DEFAULT_CHOICE.mode;

  if (PRESETS.some((item) => item.id === facts.environmentPreset)) {
    return { strategy: 'fixed', mode };
  }

  if (saved.strategy) {
    return { strategy: saved.strategy, mode };
  }

  if ((facts.savedStack && typeof facts.savedStack === 'object') || facts.legacyRailway) {
    return { strategy: 'fixed', mode };
  }

  return { ...DEFAULT_CHOICE, mode };
}

/** An app's own choice: "pick" (Pick for me for this app), "manual" (its own slots), or null (follow the workspace). */
export type ProjectChoice = 'pick' | 'manual' | null;

export function cleanProjectChoice(value: unknown): ProjectChoice {
  return value === 'pick' || value === 'manual' ? value : null;
}

/** How this app's stack is decided: picked for it, the workspace's fixed stack, or its own choices. */
export type EffectiveChoice = 'pick' | 'fixed' | 'manual';

export function effectiveChoice(project: ProjectChoice, override: unknown, workspace: StackStrategy): EffectiveChoice {
  if (project) {
    return project;
  }

  // Apps that chose slots before Pick for me existed keep their choices.
  return Object.keys(cleanOverride(override)).length > 0 ? 'manual' : workspace;
}

/** One way an app could go, in plain words. */
export interface StackOption {
  stack: Stack;

  /** "Railway (app + database)", "Vercel + Supabase", "Devr app host". */
  headline: string;

  /** Follows "because": "your app has its own server". */
  reason: string;

  /** Everything it uses works today and is connected. */
  ready: boolean;

  /** Connections to set up before it can be used. */
  needsSetup: ConnectionId[];

  /** Part of it isn't available in Devr yet. */
  comingSoon: boolean;
}

/** What Pick for me chose, why, and the next best options. */
export interface StackAdvice extends StackOption {
  reasons: string[];
  alternatives: StackOption[];
}

/* ---------- compatibility ---------- */

/** What kind of app this is, from its files. */
export interface AppFacts {
  /** Uses Devr's built-in backend (studio.backend.json). */
  builtinBackend: boolean;

  /** Has its own server: a Node server (Hono, Express...) or Python (FastAPI). */
  server: 'none' | 'node' | 'python';

  /** Stores data with PGlite, which only lives inside the preview. */
  pglite: boolean;
}

export const STATIC_APP: AppFacts = { builtinBackend: false, server: 'none', pglite: false };

/** Reads the app's kind from its files (path → text). Paths may start with /home/project/. */
export function detectAppFacts(files: Record<string, string>): AppFacts {
  const byName = new Map<string, string>();

  for (const [path, content] of Object.entries(files)) {
    byName.set(path.replace(/^\/home\/project\//, '').replace(/^\/+/, ''), content);
  }

  const pkg = byName.get('package.json') ?? '';

  const python = [...byName.entries()].some(
    ([path, content]) =>
      (path === 'requirements.txt' || path === 'pyproject.toml') && /fastapi|flask|django|uvicorn/i.test(content),
  );

  const nodeServer = /"(hono|express|fastify|koa|@hono\/node-server)"\s*:/.test(pkg);

  return {
    builtinBackend: byName.has('studio.backend.json'),
    server: python ? 'python' : nodeServer ? 'node' : 'none',
    pglite: /"@electric-sql\/pglite"\s*:/.test(pkg),
  };
}

export interface StackIssue {
  slot: Slot;
  level: 'error' | 'warning' | 'info';
  message: string;
}

/**
 * Whether these slot choices work together, and with this app. Errors stop
 * Publish; warnings and notes are shown next to the choice.
 */
export function checkStack(stack: Stack, app: AppFacts = STATIC_APP): StackIssue[] {
  const issues: StackIssue[] = [];

  for (const slot of SLOTS) {
    if (!isWorkingProvider(slot, stack[slot])) {
      issues.push({
        slot,
        level: 'error',
        message: `${providerInfo(slot, stack[slot]).label} is coming soon. Pick another option for now.`,
      });
    }
  }

  if (stack.compute === 'devr') {
    if (app.server !== 'none') {
      issues.push({
        slot: 'compute',
        level: 'error',
        message: `This app has its own ${app.server === 'python' ? 'Python' : 'Node'} server. The Devr app host only runs web apps with the built-in backend, so pick a server option such as Railway.`,
      });
    }

    if (stack.database !== 'devr') {
      issues.push({
        slot: 'database',
        level: 'error',
        message: 'Apps on the Devr app host keep their data in Devr’s built-in database.',
      });
    }
  }

  if (stack.compute === 'railway') {
    if (stack.code !== 'github') {
      issues.push({
        slot: 'code',
        level: 'error',
        message: 'Railway builds apps from GitHub, so the code needs to go to GitHub too.',
      });
    } else {
      issues.push({
        slot: 'code',
        level: 'info',
        message:
          'On Railway, each app’s code goes to its own private repository in the organization from the Railway connection.',
      });
    }

    if (stack.database === 'devr') {
      issues.push({
        slot: 'database',
        level: 'error',
        message: 'Apps on Railway get their own Railway database. Pick Railway Postgres, MySQL or MongoDB.',
      });
    }

    if (app.builtinBackend && app.server === 'none') {
      issues.push({
        slot: 'compute',
        level: 'warning',
        message:
          'This app uses Devr’s built-in sign-in and data, which only run on the Devr app host. On Railway it needs its own server code.',
      });
    }
  }

  if ((RAILWAY_DATABASES as readonly string[]).includes(stack.database) && stack.compute !== 'railway') {
    issues.push({
      slot: 'database',
      level: 'error',
      message: `${providerInfo('database', stack.database).label} is only reachable from apps that run on Railway.`,
    });
  }

  if (app.pglite) {
    issues.push({
      slot: 'database',
      level: 'warning',
      message:
        'This app keeps its data with PGlite, which only lasts inside the preview. Published, it uses the database chosen here.',
    });
  }

  return issues;
}

export function hasBlockingIssue(issues: StackIssue[]): boolean {
  return issues.some((issue) => issue.level === 'error');
}

/* ---------- publishing plan ---------- */

export interface PublishPlan {
  /** Main publish: the browser builds and uploads to the app host, or the worker sets up Railway. */
  compute: 'app-host' | 'railway-job';

  /** Also save the code to GitHub (Railway does this itself, so not then). */
  code: 'github-job' | null;
}

export function publishPlan(stack: Stack): PublishPlan {
  const compute = stack.compute === 'railway' ? 'railway-job' : 'app-host';

  return { compute, code: stack.code === 'github' && compute !== 'railway-job' ? 'github-job' : null };
}

/* ---------- GitHub code settings ---------- */

export interface GithubCodeConfig {
  /** An organization, or the account the token belongs to. */
  ownerKind: 'org' | 'user';

  /** Organization name. For 'user' it may stay empty: the token's account is used. */
  owner: string;
  layout: 'repo-per-app' | 'one-repo';

  /** Repository name per app; {app} becomes the app's short name. */
  repoPattern: string;

  /** The shared repository (one-repo). */
  repo: string;

  /** Folder per app in the shared repository; {app} becomes the app's short name. */
  folderPattern: string;
  branch: string;
}

export const DEFAULT_GITHUB_CONFIG: GithubCodeConfig = {
  ownerKind: 'org',
  owner: '',
  layout: 'repo-per-app',
  repoPattern: '{app}',
  repo: '',
  folderPattern: 'apps/{app}',
  branch: 'main',
};

export type FieldErrors = Record<string, string>;

export type ValidationResult<T> = { ok: true; config: T } | { ok: false; errors: FieldErrors };

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}$/;

function text(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function isValidBranch(value: string): boolean {
  return (
    /^[A-Za-z0-9._/-]{1,100}$/.test(value) &&
    !value.includes('..') &&
    !value.includes('//') &&
    !value.startsWith('/') &&
    !value.endsWith('/') &&
    !value.startsWith('-') &&
    !value.endsWith('.lock') &&
    !value.endsWith('.')
  );
}

/** A folder inside a repository: plain segments, no leading slash, no "..". */
export function isValidFolder(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 200 &&
    value.split('/').every((part) => /^[A-Za-z0-9_.{}-]{1,100}$/.test(part) && part !== '.' && part !== '..')
  );
}

function fill(pattern: string, slug: string): string {
  return pattern.replace(/\{app\}/g, slug);
}

export function validateGithubConfig(input: unknown): ValidationResult<GithubCodeConfig> {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const errors: FieldErrors = {};

  const ownerKind = raw.ownerKind === 'user' ? 'user' : 'org';
  const layout = raw.layout === 'one-repo' ? 'one-repo' : 'repo-per-app';
  const owner = text(raw.owner, 39);
  const repoPattern = text(raw.repoPattern, 100) || DEFAULT_GITHUB_CONFIG.repoPattern;
  const repo = text(raw.repo, 100);
  const folderPattern = text(raw.folderPattern, 200).replace(/^\/+|\/+$/g, '');
  const branch = text(raw.branch, 100) || DEFAULT_GITHUB_CONFIG.branch;

  if (ownerKind === 'org' && !owner) {
    errors.owner = 'Enter the organization’s name, as in github.com/<name>.';
  } else if (owner && !OWNER.test(owner)) {
    errors.owner = 'GitHub names use only letters, numbers and dashes.';
  }

  if (layout === 'repo-per-app') {
    if (!repoPattern.includes('{app}')) {
      errors.repoPattern = 'Include {app}, so each app gets its own repository.';
    } else if (!REPO.test(fill(repoPattern, 'my-app'))) {
      errors.repoPattern = 'Use letters, numbers, dots, dashes and {app} for the app’s name.';
    }
  } else {
    if (!repo) {
      errors.repo = 'Enter the repository’s name.';
    } else if (!REPO.test(repo)) {
      errors.repo = 'Repository names use letters, numbers, dots and dashes.';
    }

    if (!folderPattern.includes('{app}')) {
      errors.folderPattern = 'Include {app}, so each app gets its own folder.';
    } else if (!isValidFolder(folderPattern)) {
      errors.folderPattern = 'Use folder names separated by /, like apps/{app}.';
    }
  }

  if (!isValidBranch(branch)) {
    errors.branch = 'Branch names use letters, numbers, dashes, dots and /.';
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    config: {
      ownerKind,
      owner,
      layout,
      repoPattern: layout === 'repo-per-app' ? repoPattern : DEFAULT_GITHUB_CONFIG.repoPattern,
      repo: layout === 'one-repo' ? repo : '',
      folderPattern: layout === 'one-repo' ? folderPattern : DEFAULT_GITHUB_CONFIG.folderPattern,
      branch,
    },
  };
}

export interface GithubDestination {
  ownerKind: 'org' | 'user';

  /** Empty when the token's own account is used (looked up when publishing). */
  owner: string;
  repo: string;

  /** Folder inside the repository; empty for the top. */
  path: string;
  branch: string;

  /** A repository made for one app may be created; a shared one must already exist. */
  createRepo: boolean;
}

/** Where one app's code goes. */
export function githubDestination(config: GithubCodeConfig, slug: string): GithubDestination {
  const safe =
    slug
      .replace(/[^A-Za-z0-9_.-]+/g, '-')
      .replace(/^[.-]+/, '')
      .slice(0, 80) || 'app';

  if (config.layout === 'one-repo') {
    return {
      ownerKind: config.ownerKind,
      owner: config.owner,
      repo: config.repo,
      path: fill(config.folderPattern, safe),
      branch: config.branch,
      createRepo: false,
    };
  }

  return {
    ownerKind: config.ownerKind,
    owner: config.owner,
    repo: fill(config.repoPattern, safe).slice(0, 100),
    path: '',
    branch: config.branch,
    createRepo: true,
  };
}

/** "org/repo/path" for people. */
export function describeDestination(destination: Pick<GithubDestination, 'owner' | 'repo' | 'path'>): string {
  return [destination.owner || 'your account', destination.repo, destination.path].filter(Boolean).join('/');
}

/* ---------- answers for the browser ---------- */

export type KeySource = 'environment' | 'saved' | 'none';

export interface ConnectionStatus {
  id: ConnectionId;
  connected: boolean;

  /** What is missing, in plain words. */
  missing: string[];
}

/** GET /api/hosting (admins). */
export interface HostingSettingsView {
  /** Pick for me, or the fixed default stack below. */
  choice: WorkspaceChoice;

  /** The fixed default stack (used when choice.strategy is "fixed"). */
  stack: Stack;
  source: StackSource;

  /** DEVR_STACK_PRESET is set, so the default can't be changed here. */
  locked: boolean;
  github: GithubCodeConfig;
  keys: Record<string, KeySource>;
  connections: ConnectionStatus[];

  /** Providers whose connections are in place. */
  ready: Record<Slot, string[]>;

  /** GitHub is connected and where the code goes is set (Pick for me keeps code there). */
  githubCodeReady: boolean;
  issues: StackIssue[];
  canSave: boolean;
}

export interface GithubExportSummary {
  status: 'queued' | 'publishing' | 'published' | 'failed';
  where: string;
  repoUrl: string | null;
  commitUrl: string | null;
  branch: string | null;
  publishedAt: string | null;
  error: string | null;
}

/** Where one app goes, for the Publish panel and the app's page. */
export interface ProjectHostingView {
  stack: Stack;
  overridden: Slot[];
  workspace: Stack;

  /** How the stack above was decided. */
  choice: EffectiveChoice;

  /** The app follows the workspace's way of choosing (no choice of its own). */
  inherited: boolean;
  mode: PickMode;

  /** What Pick for me recommends for this app (also shown when the app chose itself). */
  advice: StackAdvice | null;

  /** Ask mode: the recommendation waits for one click before the first publish. */
  needsAnswer: boolean;

  /** "GitHub: org/repo/path" when code goes to GitHub. */
  codeWhere: string | null;
  ready: Record<Slot, string[]>;
  issues: StackIssue[];

  /** Owner or admin: may change this app's slots. */
  canChange: boolean;
  github: GithubExportSummary | null;

  /** Devr Cloud: Devr decides where the app runs, on its own accounts; there is nothing to choose or connect. */
  platformRuns?: boolean;
}

export interface TestCheck {
  label: string;
  ok: boolean;
  detail: string;
}

export interface TestConnectionResult {
  ok: boolean;
  message: string;
  checks: TestCheck[];
}

/** "Devr app host", "Railway · code on GitHub: org/repo". */
export function stackSummary(view: Pick<ProjectHostingView, 'stack' | 'codeWhere'>): string {
  const runs = providerInfo('compute', view.stack.compute).label;

  return view.stack.code === 'github' && view.codeWhere ? `${runs} · code on GitHub: ${view.codeWhere}` : runs;
}

/** What the top of the Publish panel shows: the question (Ask mode), what Devr picked, or the chosen stack. */
export function publishPanelState(
  view: Pick<ProjectHostingView, 'choice' | 'needsAnswer' | 'advice'>,
): 'ask' | 'picked' | 'chosen' {
  if (view.needsAnswer && view.advice) {
    return 'ask';
  }

  return view.choice === 'pick' && view.advice ? 'picked' : 'chosen';
}
