import type { ComputeProviderId, ConnectionId, DatabaseProviderId, FilesProviderId } from './hosting';

/*
 * The capability catalogue: what each place an app can go is good at, as
 * data. "Pick for me" (stack-advice.ts) reads only this to decide, and the
 * docs (docs/plans/where-apps-go.md) describe the same table. To teach Pick
 * for me about a provider, add or change its entry here, not code elsewhere.
 *
 * "vendor" is the account and bill a provider belongs to: fewer vendors means
 * fewer accounts and one bill. Labels, icons and connections stay in
 * hosting.ts (PROVIDERS, CONNECTIONS); whether a provider works today is
 * WORKING_PROVIDERS there.
 */

export type Vendor =
  | 'devr'
  | 'railway'
  | 'vercel'
  | 'netlify'
  | 'render'
  | 'fly'
  | 'dokploy'
  | 'coolify'
  | 'google-cloud'
  | 'azure'
  | 'aws'
  | 'supabase'
  | 'neon'
  | 'mongodb-atlas'
  | 'cloudflare';

/** The kind of database the app's code talks to. "builtin" is Devr's built-in data (no SQL). */
export type Engine = 'builtin' | 'postgres' | 'mysql' | 'mongo';

/** What a provider is especially good at. Pick for me matches these with what the app needs. */
export type Strength =
  | 'zero-setup' // nothing to connect
  | 'internal-tools' // apps for people inside the team
  | 'front-end' // web front ends (with or without serverless functions)
  | 'full-app' // apps with their own long-running server
  | 'public-traffic' // a CDN or global regions for public apps with many visitors
  | 'own-infrastructure' // runs on the team's own server
  | 'low-cost'
  | 'company-cloud' // the company's AWS, Google Cloud or Azure
  | 'auth' // sign-in included
  | 'realtime' // live updates included
  | 'file-storage' // file storage included
  | 'branches' // a database copy per environment
  | 'document-data'; // document (MongoDB-style) data

export interface ComputeCapability {
  id: ComputeProviderId;
  vendor: Vendor;
  runs: {
    /** A web front end (static files). */
    frontEnd: boolean;

    /** Devr's built-in sign-in, data and files (studio.backend.json). */
    builtinBackend: boolean;

    /** Its own long-running Node server (Hono, Express...). */
    nodeServer: boolean;

    /** Its own Python server (FastAPI). */
    pythonServer: boolean;

    /** Keeps live connections (websockets) open. */
    websockets: boolean;

    /** Has a disk that lasts between deploys, so uploads can be stored with the app. */
    persistentDisk: boolean;
  };
  strengths: Strength[];

  /** Only suggested once its connection is in place (a company cloud, or the team's own server). */
  onlyWhenConnected?: boolean;
  bestFor: string;
  avoid?: string;
}

export interface DatabaseCapability {
  id: DatabaseProviderId;
  vendor: Vendor;
  engines: Engine[];

  /**
   * Who can reach it: only the Devr app host, only apps of the same vendor
   * (a private network), or any app.
   */
  reachable: 'devr-host' | 'same-vendor' | 'anywhere';

  /** A front end with no server of its own can use it directly (its own API and sign-in). */
  frontEndAccess: boolean;
  strengths: Strength[];

  /** Front-end platforms it is a natural partner for. */
  pairsWith?: Vendor[];
  onlyWhenConnected?: boolean;

  /** How each app gets a database of its own, in plain words. */
  isolation: string;
  bestFor: string;
}

export interface FilesCapability {
  id: FilesProviderId;
  vendor: Vendor;

  /** Stored on the app's own disk (needs a compute with a lasting disk). */
  withApp: boolean;
  strengths: Strength[];
  onlyWhenConnected?: boolean;
  bestFor: string;
}

const containers = {
  frontEnd: true,
  builtinBackend: false,
  nodeServer: true,
  pythonServer: true,
  websockets: true,
  persistentDisk: true,
};

const frontEndOnly = {
  frontEnd: true,
  builtinBackend: false,
  nodeServer: false,
  pythonServer: false,
  websockets: false,
  persistentDisk: false,
};

export const COMPUTE_CATALOGUE: ComputeCapability[] = [
  {
    id: 'devr',
    vendor: 'devr',
    runs: { ...frontEndOnly, builtinBackend: true, persistentDisk: true },
    strengths: ['zero-setup', 'internal-tools', 'front-end'],
    bestFor: 'Web apps that use Devr’s built-in sign-in, data and files. Nothing to set up; ideal for internal tools.',
    avoid: 'Apps with their own Node or Python server.',
  },
  {
    id: 'railway',
    vendor: 'railway',
    runs: containers,
    strengths: ['full-app'],
    bestFor:
      'Full apps with their own server, plus Postgres, MySQL, MongoDB, Redis and disks, all in one Railway project.',
  },
  {
    id: 'vercel',
    vendor: 'vercel',
    runs: frontEndOnly,
    strengths: ['front-end', 'public-traffic'],
    bestFor: 'Front ends and serverless functions for public sites, with an outside database such as Supabase or Neon.',
    avoid: 'Long-running servers, websockets and FastAPI.',
  },
  {
    id: 'netlify',
    vendor: 'netlify',
    runs: frontEndOnly,
    strengths: ['front-end', 'public-traffic'],
    bestFor: 'Front ends and serverless functions for public sites, with an outside database such as Supabase or Neon.',
    avoid: 'Long-running servers, websockets and FastAPI.',
  },
  {
    id: 'dokploy',
    vendor: 'dokploy',
    runs: containers,
    strengths: ['full-app', 'own-infrastructure', 'low-cost'],
    onlyWhenConnected: true,
    bestFor: 'Full apps and their databases on the team’s own server (Docker based). Own infrastructure, low cost.',
  },
  {
    id: 'coolify',
    vendor: 'coolify',
    runs: containers,
    strengths: ['full-app', 'own-infrastructure', 'low-cost'],
    onlyWhenConnected: true,
    bestFor: 'Full apps and their databases on the team’s own server (Docker based). Own infrastructure, low cost.',
  },
  {
    id: 'render',
    vendor: 'render',
    runs: containers,
    strengths: ['full-app'],
    bestFor: 'Container apps with their own server, with Render’s managed Postgres.',
  },
  {
    id: 'fly',
    vendor: 'fly',
    runs: containers,
    strengths: ['full-app', 'public-traffic'],
    bestFor: 'Container apps close to users in many regions, with Fly.io Postgres.',
  },
  {
    id: 'cloud-run',
    vendor: 'google-cloud',
    runs: { ...containers, persistentDisk: false },
    strengths: ['full-app', 'company-cloud', 'public-traffic'],
    onlyWhenConnected: true,
    bestFor: 'Containers in the company’s Google Cloud, with Cloud SQL and Cloud Storage.',
  },
  {
    id: 'azure-container-apps',
    vendor: 'azure',
    runs: { ...containers, persistentDisk: false },
    strengths: ['full-app', 'company-cloud', 'public-traffic'],
    onlyWhenConnected: true,
    bestFor: 'Containers in the company’s Azure, with Azure Database for PostgreSQL and Blob Storage.',
  },
  {
    id: 'aws-app-runner',
    vendor: 'aws',
    runs: { ...containers, websockets: false, persistentDisk: false },
    strengths: ['full-app', 'company-cloud', 'public-traffic'],
    onlyWhenConnected: true,
    bestFor: 'Containers in the company’s AWS, with RDS and S3.',
    avoid: 'Live connections (websockets).',
  },
];

const ownDatabase = 'Its own database, one for Test and one for Live.';

export const DATABASE_CATALOGUE: DatabaseCapability[] = [
  {
    id: 'devr',
    vendor: 'devr',
    engines: ['builtin'],
    reachable: 'devr-host',
    frontEndAccess: true,
    strengths: ['zero-setup', 'auth', 'file-storage'],
    isolation: 'Its own data space in Devr, separate for Test and Live.',
    bestFor: 'Apps on the Devr app host: users, roles and data built in.',
  },
  {
    id: 'railway-postgres',
    vendor: 'railway',
    engines: ['postgres'],
    reachable: 'same-vendor',
    frontEndAccess: false,
    strengths: [],
    isolation: 'Its own Postgres in its own Railway project, one for Test and one for Live.',
    bestFor: 'Apps on Railway that store data in Postgres.',
  },
  {
    id: 'railway-mysql',
    vendor: 'railway',
    engines: ['mysql'],
    reachable: 'same-vendor',
    frontEndAccess: false,
    strengths: [],
    isolation: 'Its own MySQL in its own Railway project, one for Test and one for Live.',
    bestFor: 'Apps on Railway written for MySQL.',
  },
  {
    id: 'railway-mongo',
    vendor: 'railway',
    engines: ['mongo'],
    reachable: 'same-vendor',
    frontEndAccess: false,
    strengths: ['document-data'],
    isolation: 'Its own MongoDB in its own Railway project, one for Test and one for Live.',
    bestFor: 'Apps on Railway that store documents in MongoDB.',
  },
  {
    id: 'supabase',
    vendor: 'supabase',
    engines: ['postgres'],
    reachable: 'anywhere',
    frontEndAccess: true,
    strengths: ['auth', 'realtime', 'file-storage'],
    pairsWith: ['vercel', 'netlify'],
    isolation:
      'One Supabase project per app; for internal tools, one schema per app in a shared project. Test and Live are separate.',
    bestFor: 'Postgres with sign-in, file storage and live updates: the database for Vercel and Netlify front ends.',
  },
  {
    id: 'neon',
    vendor: 'neon',
    engines: ['postgres'],
    reachable: 'anywhere',
    frontEndAccess: false,
    strengths: ['branches'],
    pairsWith: ['vercel', 'netlify'],
    isolation: 'One Neon project per app, with a branch for Test and one for Live.',
    bestFor: 'Serverless Postgres with a copy per environment; works well with Vercel.',
  },
  {
    id: 'mongodb-atlas',
    vendor: 'mongodb-atlas',
    engines: ['mongo'],
    reachable: 'anywhere',
    frontEndAccess: false,
    strengths: ['document-data'],
    isolation: 'One database per app (and per environment) in your Atlas cluster.',
    bestFor: 'Document data (MongoDB) reachable from any host.',
  },
  {
    id: 'cloud-sql',
    vendor: 'google-cloud',
    engines: ['postgres', 'mysql'],
    reachable: 'anywhere',
    frontEndAccess: false,
    strengths: ['company-cloud'],
    onlyWhenConnected: true,
    isolation: ownDatabase,
    bestFor: 'Postgres or MySQL in the company’s Google Cloud, next to Cloud Run.',
  },
  {
    id: 'azure-postgres',
    vendor: 'azure',
    engines: ['postgres'],
    reachable: 'anywhere',
    frontEndAccess: false,
    strengths: ['company-cloud'],
    onlyWhenConnected: true,
    isolation: ownDatabase,
    bestFor: 'Postgres in the company’s Azure, next to Container Apps.',
  },
  {
    id: 'aws-rds',
    vendor: 'aws',
    engines: ['postgres', 'mysql'],
    reachable: 'anywhere',
    frontEndAccess: false,
    strengths: ['company-cloud'],
    onlyWhenConnected: true,
    isolation: ownDatabase,
    bestFor: 'Postgres or MySQL in the company’s AWS, next to App Runner.',
  },
  {
    id: 'render-postgres',
    vendor: 'render',
    engines: ['postgres'],
    reachable: 'anywhere',
    frontEndAccess: false,
    strengths: [],
    isolation: ownDatabase,
    bestFor: 'Managed Postgres for apps on Render.',
  },
  {
    id: 'fly-postgres',
    vendor: 'fly',
    engines: ['postgres'],
    reachable: 'same-vendor',
    frontEndAccess: false,
    strengths: [],
    isolation: ownDatabase,
    bestFor: 'Managed Postgres for apps on Fly.io.',
  },
  {
    id: 'dokploy-database',
    vendor: 'dokploy',
    engines: ['postgres', 'mysql', 'mongo'],
    reachable: 'same-vendor',
    frontEndAccess: false,
    strengths: ['own-infrastructure', 'low-cost'],
    onlyWhenConnected: true,
    isolation: 'Its own database container on your server, one for Test and one for Live.',
    bestFor: 'Databases next to the app on the team’s own Dokploy server.',
  },
  {
    id: 'coolify-database',
    vendor: 'coolify',
    engines: ['postgres', 'mysql', 'mongo'],
    reachable: 'same-vendor',
    frontEndAccess: false,
    strengths: ['own-infrastructure', 'low-cost'],
    onlyWhenConnected: true,
    isolation: 'Its own database container on your server, one for Test and one for Live.',
    bestFor: 'Databases next to the app on the team’s own Coolify server.',
  },
];

export const FILES_CATALOGUE: FilesCapability[] = [
  {
    id: 'devr',
    vendor: 'devr',
    withApp: true,
    strengths: ['zero-setup'],
    bestFor: 'Uploads stored with the app: Devr’s built-in files, or the app’s own disk.',
  },
  {
    id: 's3',
    vendor: 'aws',
    withApp: false,
    strengths: ['company-cloud'],
    onlyWhenConnected: true,
    bestFor: 'Files in the company’s AWS, next to App Runner.',
  },
  {
    id: 'gcs',
    vendor: 'google-cloud',
    withApp: false,
    strengths: ['company-cloud'],
    onlyWhenConnected: true,
    bestFor: 'Files in the company’s Google Cloud, next to Cloud Run.',
  },
  {
    id: 'azure-blob',
    vendor: 'azure',
    withApp: false,
    strengths: ['company-cloud'],
    onlyWhenConnected: true,
    bestFor: 'Files in the company’s Azure, next to Container Apps.',
  },
  {
    id: 'r2',
    vendor: 'cloudflare',
    withApp: false,
    strengths: ['low-cost'],
    bestFor: 'Low-cost file storage with no download fees; works with any host.',
  },
  {
    id: 'supabase-storage',
    vendor: 'supabase',
    withApp: false,
    strengths: ['file-storage'],
    bestFor: 'Files next to a Supabase database, with the same sign-in.',
  },
];

/** The connection each vendor is reached with (Devr needs none). */
export const VENDOR_CONNECTION: Record<Vendor, ConnectionId | null> = {
  devr: null,
  railway: 'railway',
  vercel: 'vercel',
  netlify: 'netlify',
  render: 'render',
  fly: 'fly',
  dokploy: 'dokploy',
  coolify: 'coolify',
  'google-cloud': 'google-cloud',
  azure: 'azure',
  aws: 'aws',
  supabase: 'supabase',
  neon: 'neon',
  'mongodb-atlas': 'mongodb-atlas',
  cloudflare: 'cloudflare',
};

export function computeCapability(id: string): ComputeCapability | undefined {
  return COMPUTE_CATALOGUE.find((item) => item.id === id);
}

export function databaseCapability(id: string): DatabaseCapability | undefined {
  return DATABASE_CATALOGUE.find((item) => item.id === id);
}

export function filesCapability(id: string): FilesCapability | undefined {
  return FILES_CATALOGUE.find((item) => item.id === id);
}
