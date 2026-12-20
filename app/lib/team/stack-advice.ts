import type { BriefNeeds, BriefStack } from './brief';
import {
  CONNECTIONS,
  detectAppFacts,
  providerInfo,
  WORKING_PROVIDERS,
  type ConnectionId,
  type Slot,
  type Stack,
  type StackAdvice,
  type StackOption,
} from './hosting';
import {
  COMPUTE_CATALOGUE,
  DATABASE_CATALOGUE,
  FILES_CATALOGUE,
  VENDOR_CONNECTION,
  type ComputeCapability,
  type DatabaseCapability,
  type Engine,
  type FilesCapability,
  type Vendor,
} from './stack-catalogue';

/*
 * "Pick for me": a deterministic recommender. What an app needs (from the AI
 * product brief's structured fields and the project's files) plus what the
 * workspace has connected → one stack, plain-words reasons and the next best
 * options. Every fact about providers comes from the capability catalogue
 * (stack-catalogue.ts); this file only matches and scores.
 *
 * Tie-breaks: fewer providers (one bill), what is already connected, the
 * compute's own cloud for data and files. A provider that is coming soon, or
 * not connected yet, is never the final choice while a ready one fits; it can
 * show up as an alternative marked "needs setup".
 */

/* ---------- what an app needs ---------- */

export interface AppNeeds {
  /** Its own server: none (a web front end), Node, or Python (FastAPI). */
  server: 'none' | 'node' | 'python';

  /** Uses Devr's built-in sign-in, data and files (studio.backend.json). */
  builtinBackend: boolean;

  /** Keeps data: relational (tables) or document (MongoDB-style). */
  database: 'none' | 'relational' | 'document';

  /** The database its code is written for, when known. */
  engine: Engine | null;
  uploads: boolean;
  signIn: boolean;
  realtime: boolean;

  /** For people inside the team, or the public. */
  audience: 'internal' | 'public';
  scale: 'small' | 'medium' | 'large';
}

/** A plain front end with nothing to store: the simplest app. */
export const STATIC_NEEDS: AppNeeds = {
  server: 'none',
  builtinBackend: false,
  database: 'none',
  engine: null,
  uploads: false,
  signIn: false,
  realtime: false,
  audience: 'internal',
  scale: 'small',
};

/** Typical apps, to show what Pick for me does with the workspace's connections (Settings, setup). */
export const SAMPLE_APPS: { label: string; needs: AppNeeds }[] = [
  {
    label: 'Apps with Devr’s built-in sign-in and data',
    needs: { ...STATIC_NEEDS, builtinBackend: true, database: 'relational', engine: 'builtin', signIn: true },
  },
  {
    label: 'Apps with their own server',
    needs: { ...STATIC_NEEDS, server: 'node', database: 'relational', engine: 'postgres', signIn: true },
  },
  {
    label: 'Python (FastAPI) apps',
    needs: { ...STATIC_NEEDS, server: 'python', database: 'relational', engine: 'postgres', signIn: true },
  },
];

/** What the brief says (both optional: older projects have no brief, or a brief without needs). */
export interface BriefFacts {
  stack?: Pick<BriefStack, 'app' | 'database'> | null;
  needs?: BriefNeeds | null;
}

/*
 * Code signals: which libraries mean which database or feature. These are
 * package names in package.json, requirements.txt or pyproject.toml, so they
 * describe the code that was written, not what someone typed.
 */
const PACKAGE_SIGNALS: Record<'postgres' | 'mysql' | 'mongo' | 'sql' | 'uploads' | 'realtime' | 'signIn', string[]> = {
  postgres: [
    'pg',
    'postgres',
    '@neondatabase/serverless',
    '@electric-sql/pglite',
    '@vercel/postgres',
    '@supabase/supabase-js',
    'psycopg',
    'psycopg2',
    'psycopg2-binary',
    'asyncpg',
  ],
  mysql: ['mysql2', 'mysql', 'pymysql', 'aiomysql', 'mysqlclient'],
  mongo: ['mongoose', 'mongodb', 'pymongo', 'motor', 'beanie'],
  sql: ['drizzle-orm', 'prisma', '@prisma/client', 'kysely', 'sqlalchemy', 'sqlmodel'],
  uploads: ['multer', 'busboy', 'formidable', '@aws-sdk/client-s3', 'python-multipart', 'boto3'],
  realtime: ['socket.io', 'ws', '@hono/node-ws', 'pusher', 'websockets', 'python-socketio'],
  signIn: [
    'better-auth',
    'lucia',
    'passport',
    'next-auth',
    '@auth/core',
    'jsonwebtoken',
    'jose',
    'bcrypt',
    'bcryptjs',
    'argon2',
    '@supabase/supabase-js',
    'passlib',
    'pyjwt',
    'python-jose',
    'fastapi-users',
    'authlib',
  ],
};

function normalize(files: Record<string, string>): Map<string, string> {
  const byName = new Map<string, string>();

  for (const [path, content] of Object.entries(files)) {
    byName.set(path.replace(/^\/home\/project\//, '').replace(/^\/+/, ''), content);
  }

  return byName;
}

/** Package names the project depends on (Node and Python), lower case. */
export function packageNames(files: Record<string, string>): Set<string> {
  const byName = normalize(files);
  const names = new Set<string>();

  try {
    const pkg = JSON.parse(byName.get('package.json') ?? '{}') as Record<string, Record<string, string> | undefined>;

    for (const group of ['dependencies', 'devDependencies']) {
      for (const name of Object.keys(pkg[group] ?? {})) {
        names.add(name.toLowerCase());
      }
    }
  } catch {
    // A package.json being edited may not parse; the other files still count.
  }

  for (const line of (byName.get('requirements.txt') ?? '').split('\n')) {
    const name = line.trim().match(/^([A-Za-z0-9_.-]+)/)?.[1];

    if (name) {
      names.add(name.toLowerCase());
    }
  }

  for (const match of (byName.get('pyproject.toml') ?? '').matchAll(
    /["']([A-Za-z0-9_.-]+)\s*(?:\[[^\]]*\])?\s*[<>=~!^]?/g,
  )) {
    names.add(match[1].toLowerCase());
  }

  return names;
}

interface BackendFacts {
  collections: number;
  files: boolean;
  devrOnly: boolean;
}

function backendFacts(files: Record<string, string>): BackendFacts | null {
  const text = normalize(files).get('studio.backend.json');

  if (text === undefined) {
    return null;
  }

  try {
    const config = JSON.parse(text) as {
      collections?: Record<string, unknown>;
      files?: unknown;
      devr?: { enabled?: boolean; only?: boolean };
    };

    return {
      collections: Object.keys(config.collections ?? {}).length,
      files: Boolean(config.files),
      devrOnly: config.devr?.enabled !== false && config.devr?.only === true,
    };
  } catch {
    return { collections: 0, files: false, devrOnly: false };
  }
}

const BRIEF_SERVER: Record<BriefStack['app'], AppNeeds['server']> = {
  'React + Node': 'node',
  'React + FastAPI': 'python',
  'React (no server)': 'none',
};

const BRIEF_ENGINE: Record<BriefStack['database'], Engine | null> = {
  Postgres: 'postgres',
  MySQL: 'mysql',
  MongoDB: 'mongo',
  None: null,
};

/**
 * What an app needs, from its files (path → text; the code that exists wins)
 * and its brief (what it is meant to be: who uses it, how big, which features).
 */
export function deriveAppNeeds(files: Record<string, string> | null, brief: BriefFacts | null = null): AppNeeds {
  const source = files ?? {};
  const byName = normalize(source);
  const hasCode = byName.has('package.json') || byName.has('requirements.txt') || byName.has('pyproject.toml');
  const facts = detectAppFacts(source);
  const names = packageNames(source);
  const backend = backendFacts(source);
  const uses = (signal: keyof typeof PACKAGE_SIGNALS) => PACKAGE_SIGNALS[signal].some((name) => names.has(name));
  const briefNeeds = brief?.needs ?? null;

  const server = hasCode ? facts.server : brief?.stack ? BRIEF_SERVER[brief.stack.app] : 'none';
  const builtinBackend = Boolean(backend);
  const briefEngine = brief?.stack ? BRIEF_ENGINE[brief.stack.database] : null;

  let engine: Engine | null = uses('mongo')
    ? 'mongo'
    : uses('mysql')
      ? 'mysql'
      : uses('postgres')
        ? 'postgres'
        : uses('sql')
          ? briefEngine === 'mysql'
            ? 'mysql'
            : 'postgres'
          : null;

  if (!engine && server === 'none' && backend) {
    engine = backend.collections > 0 ? 'builtin' : null;
  }

  if (!engine && !hasCode) {
    engine = briefEngine;
  }

  return {
    server,
    builtinBackend,
    database: engine === 'mongo' ? 'document' : engine ? 'relational' : 'none',
    engine,
    uploads: Boolean(backend?.files) || uses('uploads') || Boolean(briefNeeds?.uploads),
    signIn: Boolean(backend) || uses('signIn') || Boolean(briefNeeds?.signIn),
    realtime: uses('realtime') || Boolean(briefNeeds?.realtime),
    audience: backend?.devrOnly ? 'internal' : (briefNeeds?.audience ?? 'internal'),
    scale: briefNeeds?.scale ?? 'small',
  };
}

/* ---------- compatibility (from the catalogue) ---------- */

export interface CompatibilityProblem {
  slot: Slot;
  message: string;
}

const ENGINE_LABELS: Record<Engine, string> = {
  builtin: 'Devr built-in',
  postgres: 'Postgres',
  mysql: 'MySQL',
  mongo: 'MongoDB',
};

const label = (slot: Slot, id: string) => providerInfo(slot, id).label;

function vendorHome(vendor: Vendor): string {
  const compute = COMPUTE_CATALOGUE.find((item) => item.vendor === vendor);
  return compute ? label('compute', compute.id) : vendor;
}

/** Why this stack can't run this app, in plain words (empty: it can). Coming-soon status is checked elsewhere. */
export function compatibilityProblems(stack: Stack, needs: AppNeeds): CompatibilityProblem[] {
  const compute = COMPUTE_CATALOGUE.find((item) => item.id === stack.compute);
  const database = DATABASE_CATALOGUE.find((item) => item.id === stack.database);
  const files = FILES_CATALOGUE.find((item) => item.id === stack.files);
  const problems: CompatibilityProblem[] = [];

  if (!compute || !database || !files) {
    return problems;
  }

  const runs = label('compute', compute.id);
  const db = label('database', database.id);

  if (needs.server !== 'none' && !(needs.server === 'python' ? compute.runs.pythonServer : compute.runs.nodeServer)) {
    const what = needs.server === 'python' ? 'a Python (FastAPI) server' : 'its own server that keeps running';

    const only = compute.runs.builtinBackend
      ? 'web apps that use Devr’s built-in backend'
      : 'front ends and short serverless functions';

    const subject = compute.id === 'devr' ? `The ${runs}` : runs;
    problems.push({ slot: 'compute', message: `${subject} only runs ${only}, not ${what}.` });
  }

  if (needs.server === 'none' && needs.builtinBackend && !compute.runs.builtinBackend) {
    problems.push({
      slot: 'compute',
      message: 'This app uses Devr’s built-in sign-in and data, which only run on the Devr app host.',
    });
  }

  if (needs.realtime && needs.server !== 'none' && !compute.runs.websockets) {
    problems.push({ slot: 'compute', message: `${runs} can’t keep live connections (websockets) open.` });
  }

  // A front end that keeps nothing needs no database at all: the built-in one stands for "none" there.
  const nothingToStore = needs.database === 'none' && database.id === 'devr' && !compute.runs.nodeServer;

  if (database.reachable === 'devr-host' && compute.id !== 'devr' && !nothingToStore) {
    problems.push({ slot: 'database', message: `${db} only works with the Devr app host.` });
  }

  if (compute.id === 'devr' && database.id !== 'devr') {
    problems.push({
      slot: 'database',
      message: 'Apps on the Devr app host keep their data in Devr’s built-in database.',
    });
  }

  if (database.reachable === 'same-vendor' && compute.vendor !== database.vendor) {
    problems.push({
      slot: 'database',
      message: `${db} is only reachable from apps on ${vendorHome(database.vendor)}.`,
    });
  }

  if (needs.database !== 'none') {
    if (database.engines.includes('builtin')) {
      if (needs.server === 'none' && !needs.builtinBackend) {
        problems.push({
          slot: 'database',
          message:
            'This app doesn’t use Devr’s built-in backend, so it needs a database it can reach on its own, such as Supabase.',
        });
      }
    } else {
      const wanted: Engine[] = needs.engine
        ? [needs.engine]
        : needs.database === 'document'
          ? ['mongo']
          : ['postgres', 'mysql'];

      if (!wanted.some((engine) => database.engines.includes(engine))) {
        problems.push({
          slot: 'database',
          message: `${db} doesn’t store ${wanted.map((engine) => ENGINE_LABELS[engine]).join(' or ')} data, which this app is written for.`,
        });
      } else if (needs.server === 'none' && !database.frontEndAccess) {
        problems.push({
          slot: 'database',
          message: `A front end can’t use ${db} on its own: it needs a server, or a database with its own sign-in such as Supabase.`,
        });
      }
    }
  }

  if (compute.id === 'devr' && files.id !== 'devr') {
    problems.push({
      slot: 'files',
      message: 'Apps on the Devr app host keep uploads in Devr’s built-in files.',
    });
  }

  if (needs.uploads && files.withApp && !compute.runs.persistentDisk) {
    problems.push({
      slot: 'files',
      message: `${runs} has no lasting disk, so uploads need file storage such as Cloudflare R2, Amazon S3 or Supabase Storage.`,
    });
  }

  return problems;
}

/* ---------- scoring ---------- */

/** How much each fact counts. Bigger is better; fit to the app outweighs everything else. */
export const WEIGHTS = {
  shape: 30, // runs this kind of app well: a front end, or a full app with its own server
  internal: 20, // internal tools on the zero-setup host
  publicTraffic: 10, // public apps on a CDN or global regions
  largeScale: 10, // many users: favour platforms built for traffic, not the shared host
  zeroSetup: 5,
  lowCost: 3,
  connected: 20, // the team already connected this platform
  feature: 10, // a needed feature comes included (sign-in, live updates)
  pairs: 8, // a natural partner for the front-end platform
  documentData: 5,
  extraVendor: -12, // each extra account and bill
};

export interface ConnectionsState {
  /** Connections that are set up and tested. */
  connected: readonly ConnectionId[];

  /** GitHub is connected and where the code goes is set. */
  githubCodeReady?: boolean;
}

export interface AdviceOptions {
  /** What Devr can publish to today (defaults to WORKING_PROVIDERS; tests pass future ones). */
  working?: { [K in Slot]: readonly string[] };

  /**
   * Offer only what works now, never something to connect first: for a server where the platform
   * runs hosting itself (Devr Cloud), where nobody can connect anything.
   */
  onlyReady?: boolean;
}

interface Candidate {
  stack: Stack;
  compute: ComputeCapability;
  database: DatabaseCapability;
  files: FilesCapability;
  score: number;
  vendors: number;
  order: number;
  missing: ConnectionId[];
  comingSoon: boolean;
  status: 0 | 1 | 2; // 0 ready, 1 needs a connection, 2 coming soon
}

function vendorsOf(compute: ComputeCapability, database: DatabaseCapability, files: FilesCapability, needs: AppNeeds) {
  const vendors = new Set<Vendor>([compute.vendor]);

  if (database.id !== 'devr') {
    vendors.add(database.vendor);
  }

  if (needs.uploads && !files.withApp) {
    vendors.add(files.vendor);
  }

  return vendors;
}

function score(
  compute: ComputeCapability,
  database: DatabaseCapability,
  files: FilesCapability,
  needs: AppNeeds,
  connected: Set<ConnectionId>,
): { score: number; vendors: number } {
  const has = (strengths: string[], strength: string) => strengths.includes(strength);

  let total = 0;

  if (needs.server !== 'none' ? has(compute.strengths, 'full-app') : has(compute.strengths, 'front-end')) {
    total += WEIGHTS.shape;
  }

  if (has(compute.strengths, 'internal-tools')) {
    total += needs.audience === 'internal' ? WEIGHTS.internal : 0;
    total -= needs.scale === 'large' ? WEIGHTS.largeScale : 0;
  }

  if (has(compute.strengths, 'public-traffic')) {
    total += needs.audience === 'public' ? WEIGHTS.publicTraffic : 0;
    total += needs.scale === 'large' ? WEIGHTS.largeScale : 0;
  }

  total += has(compute.strengths, 'zero-setup') ? WEIGHTS.zeroSetup : 0;
  total += has(compute.strengths, 'low-cost') ? WEIGHTS.lowCost : 0;

  const platform = VENDOR_CONNECTION[compute.vendor];
  total += platform && connected.has(platform) ? WEIGHTS.connected : 0;

  if (needs.database !== 'none') {
    total += needs.signIn && needs.server === 'none' && has(database.strengths, 'auth') ? WEIGHTS.feature : 0;
    total += needs.realtime && has(database.strengths, 'realtime') ? WEIGHTS.feature : 0;
    total += database.pairsWith?.includes(compute.vendor) ? WEIGHTS.pairs : 0;
    total += needs.database === 'document' && has(database.strengths, 'document-data') ? WEIGHTS.documentData : 0;
  }

  const vendors = vendorsOf(compute, database, files, needs).size;

  return { score: total + WEIGHTS.extraVendor * (vendors - 1), vendors };
}

function neededConnections(stack: Stack): ConnectionId[] {
  const needs = new Set<ConnectionId>();

  for (const slot of ['compute', 'database', 'files', 'code'] as const) {
    for (const need of providerInfo(slot, stack[slot]).needs) {
      needs.add(need);
    }
  }

  return [...needs];
}

const connectionLabel = (id: ConnectionId) => CONNECTIONS.find((item) => item.id === id)?.label ?? id;

function listing(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "Railway (app + database)", "Vercel + Supabase", "Devr app host". */
export function stackHeadline(stack: Stack, needs: AppNeeds = STATIC_NEEDS): string {
  const compute = COMPUTE_CATALOGUE.find((item) => item.id === stack.compute);
  const database = DATABASE_CATALOGUE.find((item) => item.id === stack.database);
  const files = FILES_CATALOGUE.find((item) => item.id === stack.files);
  const runs = label('compute', stack.compute);

  if (!compute || !database || stack.compute === 'devr') {
    return runs;
  }

  const parts = [runs];

  if (needs.database !== 'none') {
    if (database.vendor === compute.vendor) {
      parts[0] = `${runs} (app + database)`;
    } else {
      parts.push(label('database', stack.database));
    }
  }

  if (needs.uploads && files && !files.withApp && files.vendor !== database.vendor && files.vendor !== compute.vendor) {
    parts.push(label('files', stack.files));
  }

  return parts.join(' + ');
}

/** Follows "because": the main fact about the app. */
export function needsReason(needs: AppNeeds): string {
  if (needs.server === 'python') {
    return 'your app has its own Python server';
  }

  if (needs.server === 'node') {
    return 'your app has its own server';
  }

  if (needs.builtinBackend) {
    return 'your app uses Devr’s built-in sign-in and data';
  }

  if (needs.database !== 'none') {
    return needs.signIn
      ? 'your app is a front end that needs sign-in and data'
      : 'your app is a front end that keeps data';
  }

  return 'your app is a web front end with nothing to store';
}

/** What makes this option good, for an alternative's one line. */
function optionReason(candidate: Candidate, needs: AppNeeds): string {
  const { compute, database } = candidate;

  if (compute.id === 'devr') {
    return 'nothing to set up';
  }

  if (compute.strengths.includes('own-infrastructure')) {
    return 'it runs on your own server';
  }

  if (compute.strengths.includes('company-cloud')) {
    return 'it stays in your company cloud';
  }

  if (needs.database !== 'none' && database.vendor === compute.vendor) {
    return 'the app and its database are on one account';
  }

  if (database.pairsWith?.includes(compute.vendor)) {
    return `${label('database', database.id)} gives the front end its database`;
  }

  return needs.server === 'none' ? 'it serves front ends fast' : 'it runs apps with their own server';
}

function toOption(candidate: Candidate, needs: AppNeeds, reason: string): StackOption {
  return {
    stack: candidate.stack,
    headline: stackHeadline(candidate.stack, needs),
    reason,
    ready: candidate.status === 0,
    needsSetup: candidate.missing,
    comingSoon: candidate.comingSoon,
  };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The stack Devr picks for an app, why, and up to two alternatives. Pure
 * and deterministic: the same needs and connections always give the same answer.
 */
export function recommendStack(
  needs: AppNeeds,
  connections: ConnectionsState,
  options: AdviceOptions = {},
): StackAdvice {
  const working = options.working ?? WORKING_PROVIDERS;
  const connected = new Set(connections.connected);
  const isWorking = (slot: Slot, id: string) => (working[slot] as readonly string[]).includes(id);

  const visible = <T extends { vendor: Vendor; onlyWhenConnected?: boolean }>(item: T) => {
    const connection = VENDOR_CONNECTION[item.vendor];
    return !item.onlyWhenConnected || (connection !== null && connected.has(connection));
  };

  const githubCode = Boolean(connections.githubCodeReady) && connected.has('github');
  const candidates: Candidate[] = [];

  COMPUTE_CATALOGUE.filter(visible).forEach((compute, computeIndex) => {
    DATABASE_CATALOGUE.filter(visible).forEach((database, databaseIndex) => {
      FILES_CATALOGUE.filter(visible).forEach((files, filesIndex) => {
        // Without uploads the files slot stays with the app: nothing to store elsewhere.
        if (!needs.uploads && !files.withApp) {
          return;
        }

        const needsGithub = providerInfo('compute', compute.id).needs.includes('github');

        const stack: Stack = {
          code: needsGithub || (githubCode && isWorking('code', 'github')) ? 'github' : 'none',
          compute: compute.id,
          database: database.id,
          files: files.id,
        };

        if (compatibilityProblems(stack, needs).length > 0) {
          return;
        }

        const comingSoon = (['compute', 'database', 'files', 'code'] as const).some(
          (slot) => !isWorking(slot, stack[slot]),
        );

        const missing = neededConnections(stack).filter((id) => !connected.has(id));
        const scored = score(compute, database, files, needs, connected);

        candidates.push({
          stack,
          compute,
          database,
          files,
          ...scored,
          order: computeIndex * 10_000 + databaseIndex * 100 + filesIndex,
          missing,
          comingSoon,
          status: comingSoon ? 2 : missing.length > 0 ? 1 : 0,
        });
      });
    });
  });

  if (options.onlyReady) {
    candidates.splice(0, candidates.length, ...candidates.filter((candidate) => candidate.status === 0));
  }

  // Ready first (never pick what can't be used yet while something ready fits), then fit, one bill, catalogue order.
  candidates.sort((a, b) => a.status - b.status || b.score - a.score || a.vendors - b.vendors || a.order - b.order);

  const best = candidates[0];

  if (!best) {
    // Nothing in the catalogue fits (should not happen): the simple stack, explained.
    const stack: Stack = { code: 'none', compute: 'devr', database: 'devr', files: 'devr' };

    return {
      stack,
      headline: stackHeadline(stack, needs),
      reason: needsReason(needs),
      ready: true,
      needsSetup: [],
      comingSoon: false,
      reasons: [`${capitalize(needsReason(needs))}.`],
      alternatives: [],
    };
  }

  const reasons = [`${capitalize(needsReason(needs))}.`];
  const runs = label('compute', best.compute.id);

  if (best.status !== 0) {
    // Say why the hosts that are ready can't take it, then what to set up.
    const readyHosts = COMPUTE_CATALOGUE.filter(
      (compute) =>
        visible(compute) &&
        isWorking('compute', compute.id) &&
        providerInfo('compute', compute.id).needs.every((need) => connected.has(need)),
    );

    for (const compute of readyHosts) {
      const problem = compatibilityProblems(
        { code: 'none', compute: compute.id, database: 'devr', files: 'devr' },
        { ...needs, database: 'none', uploads: false },
      ).find((item) => item.slot === 'compute');

      if (problem) {
        reasons.push(problem.message);
      }
    }

    for (const id of connections.connected) {
      const compute = COMPUTE_CATALOGUE.find((item) => item.vendor === id && !readyHosts.includes(item));

      const problem = compute
        ? compatibilityProblems(
            { code: 'none', compute: compute.id, database: 'devr', files: 'devr' },
            { ...needs, database: 'none', uploads: false },
          ).find((item) => item.slot === 'compute')
        : null;

      if (problem) {
        reasons.push(problem.message);
      }
    }

    reasons.push(
      best.status === 2
        ? `${runs} fits it best, but isn’t available in Devr yet.`
        : `Connect ${listing(best.missing.map(connectionLabel))} to publish it on ${runs}.`,
    );
  } else {
    if (best.compute.id === 'devr') {
      reasons.push('Nothing to set up: it gets a link right away.');
    } else {
      const platform = VENDOR_CONNECTION[best.compute.vendor];

      if (platform && connected.has(platform)) {
        reasons.push(`${runs} is already connected.`);
      }

      if (needs.database !== 'none' && best.database.vendor === best.compute.vendor) {
        reasons.push(`The app and its database are both on ${runs}: one account, one bill.`);
      } else if (needs.database !== 'none' && best.database.pairsWith?.includes(best.compute.vendor)) {
        const extras = [
          needs.signIn && best.database.strengths.includes('auth') ? 'sign-in' : null,
          needs.uploads && best.database.strengths.includes('file-storage') ? 'file storage' : null,
          needs.realtime && best.database.strengths.includes('realtime') ? 'live updates' : null,
        ].filter((item): item is string => Boolean(item));

        reasons.push(
          `${label('database', best.database.id)} gives the ${runs} front end its database${
            extras.length > 0 ? `, ${listing(extras)}` : ''
          }.`,
        );
      }
    }

    if (best.stack.code === 'github') {
      reasons.push('Its code is kept on GitHub.');
    }
  }

  // Alternatives: the best option on each other host, ready ones first.
  const seen = new Set([best.compute.id]);
  const alternatives: StackOption[] = [];

  for (const candidate of candidates) {
    if (alternatives.length >= 2) {
      break;
    }

    if (seen.has(candidate.compute.id)) {
      continue;
    }

    seen.add(candidate.compute.id);
    alternatives.push(toOption(candidate, needs, optionReason(candidate, needs)));
  }

  return { ...toOption(best, needs, needsReason(needs)), reasons, alternatives };
}
