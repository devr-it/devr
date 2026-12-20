import type { ProjectHostingView } from './hosting';

/*
 * Own hosting for published apps (a Railway project, a database and a GitHub
 * repository per app). Shared by the server and the browser: only statuses,
 * addresses and wording live here, never provider ids or keys.
 */

export type InfraStatus = 'queued' | 'provisioning' | 'live' | 'needs_attention' | 'archived' | 'deleted';

export type InfraStepKey = 'repo' | 'database' | 'deploying' | 'live';

export type InfraStepState = 'done' | 'active' | 'waiting' | 'failed';

export interface InfraStep {
  key: InfraStepKey;
  label: string;
  state: InfraStepState;
}

export interface InfraDomain {
  domain: string;
  records: { type: string; host: string; value: string; status: string }[];
}

export interface InfraTask {
  kind: string;
  label: string;
  state: 'waiting' | 'running' | 'failed';
  message: string | null;
}

export interface InfraSummary {
  status: InfraStatus;
  steps: InfraStep[];
  devUrl: string | null;
  liveUrl: string | null;
  repoUrl: string | null;
  deploy: { status: string | null; label: string; tone: 'good' | 'busy' | 'bad' | 'idle' };
  lastError: string | null;
  liveAt: string | null;
  archivedAt: string | null;
  deleteAfter: string | null;
  domains: InfraDomain[];
  tasks: InfraTask[];
}

/** GET /api/infra answer. */
export interface InfraView {
  /** Railway and GitHub are connected for this workspace. */
  available: boolean;

  /** Admins only: which connections are missing. */
  missing: string[];

  /** The background service has checked in recently. */
  workerOnline: boolean;
  canEdit: boolean;
  canManage: boolean;
  isAdmin: boolean;
  limit: { used: number; max: number };
  infra: InfraSummary | null;

  /** Where this app goes (its stack), added by the hosting service. */
  hosting?: ProjectHostingView;
}

export interface InfraDeployment {
  /** Opaque reference (never the provider's id). */
  ref: string;
  status: string;
  label: string;
  tone: 'good' | 'busy' | 'bad' | 'idle';
  createdAt: string;
  message: string | null;
  current: boolean;
}

export interface InfraDetails {
  production: InfraDeployment[];
  dev: InfraDeployment[];
}

export const STEP_LABELS: Record<InfraStepKey, string> = {
  repo: 'Creating your code repository',
  database: 'Setting up your database',
  deploying: 'Deploying',
  live: 'Live',
};

const STEP_ORDER: InfraStepKey[] = ['repo', 'database', 'deploying', 'live'];

export function infraSteps(status: InfraStatus, stage: string): InfraStep[] {
  const current = Math.max(0, STEP_ORDER.indexOf(stage as InfraStepKey));

  return STEP_ORDER.map((key, index) => {
    let state: InfraStepState;

    if (status === 'live' || status === 'archived') {
      state = 'done';
    } else if (index < current) {
      state = 'done';
    } else if (index === current) {
      state = status === 'needs_attention' ? 'failed' : 'active';
    } else {
      state = 'waiting';
    }

    return { key, label: STEP_LABELS[key], state };
  });
}

export function deployLabel(status: string | null): { label: string; tone: 'good' | 'busy' | 'bad' | 'idle' } {
  switch (status) {
    case 'SUCCESS':
      return { label: 'Running', tone: 'good' };
    case 'BUILDING':
      return { label: 'Building', tone: 'busy' };
    case 'DEPLOYING':
    case 'INITIALIZING':
    case 'QUEUED':
    case 'WAITING':
      return { label: 'Deploying', tone: 'busy' };
    case 'FAILED':
      return { label: 'Didn’t start', tone: 'bad' };
    case 'CRASHED':
      return { label: 'Stopped unexpectedly', tone: 'bad' };
    case 'REMOVED':
    case 'REMOVING':
      return { label: 'Replaced', tone: 'idle' };
    case 'SLEEPING':
      return { label: 'Sleeping', tone: 'idle' };
    case 'SKIPPED':
      return { label: 'Skipped', tone: 'idle' };
    case 'NEEDS_APPROVAL':
      return { label: 'Waiting for approval', tone: 'busy' };
    case null:
    case undefined:
    case '':
      return { label: 'Not deployed yet', tone: 'idle' };
    default:
      return { label: 'Updating', tone: 'busy' };
  }
}

export const TASK_LABELS: Record<string, string> = {
  provision: 'Setting up hosting',
  'sync-dev': 'Saving the latest version',
  publish: 'Publishing',
  'watch-deploy': 'Checking the deployment',
  redeploy: 'Restarting',
  rollback: 'Rolling back',
  'add-domain': 'Adding your domain',
  archive: 'Stopping the app',
  pause: 'Pausing the app',
  'delete-project': 'Removing the app',
  'github-export': 'Saving the code to GitHub',
};

export const DATABASE_KINDS = ['postgres', 'mysql', 'mongo', 'redis', 'none'] as const;

export type DatabaseKind = (typeof DATABASE_KINDS)[number];

export function isDatabaseKind(value: unknown): value is DatabaseKind {
  return typeof value === 'string' && (DATABASE_KINDS as readonly string[]).includes(value);
}

/** Days and hours left before an archived app is removed for good. */
export function timeLeft(until: string | null, now = Date.now()): string {
  if (!until) {
    return '';
  }

  const ms = Date.parse(until) - now;

  if (ms <= 0) {
    return 'soon';
  }

  const days = Math.floor(ms / 86_400_000);

  return days >= 1 ? `${days} day${days === 1 ? '' : 's'}` : `${Math.max(1, Math.round(ms / 3_600_000))} h`;
}

/**
 * Which publishing the Publish button offers. Own hosting only when Railway and
 * GitHub are connected (or the app already has it); otherwise the shared app
 * host, exactly as before.
 */
export function publishMode(
  view: Pick<InfraView, 'available' | 'infra' | 'hosting'> | null | undefined,
): 'own' | 'shared' {
  if (view?.hosting) {
    return view.hosting.stack.compute === 'railway' ? 'own' : 'shared';
  }

  return view && (view.available || view.infra) ? 'own' : 'shared';
}
