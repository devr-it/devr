import { loadAppInputs, type AppInputs } from './app-needs';
import { codeProvider, computeProvider, connectionProvider } from './providers';
import { infraAvailable, infraConfig } from '~/lib/.server/infra/config';
import { sqlHostingStore, type HostingStore } from '~/lib/.server/infra/hosting-store';
import type { HttpTransport } from '~/lib/.server/infra/http';
import { enqueueJob } from '~/lib/.server/infra/jobs';
import { access, getInfraView, requestPublish } from '~/lib/.server/infra/studio';
import { AppError, ensureApp } from '~/lib/.server/team/apps';
import type { TeamUser } from '~/lib/.server/team/auth';
import { hasSecretKey } from '~/lib/.server/team/secrets';
import { audit, type RequestMeta } from '~/lib/.server/team/security';
import type { Sql, TeamEnv } from '~/lib/.server/team/sql';
import { setByEnvironment } from '~/lib/.server/team/workspace-keys';
import { editionName } from '~/lib/edition';
import {
  checkStack,
  cleanChoice,
  cleanOverride,
  cleanProjectChoice,
  completeStack,
  CONNECTIONS,
  DEFAULT_GITHUB_CONFIG,
  describeDestination,
  effectiveChoice,
  githubDestination,
  hasBlockingIssue,
  isConnectionId,
  isWorkingProvider,
  providerInfo,
  publishPlan,
  railwayDatabaseKind,
  resolveStack,
  SLOTS,
  validateGithubConfig,
  WORKING_PROVIDERS,
  workspaceChoice,
  workspaceStack,
  type ConnectionId,
  type ConnectionStatus,
  type FieldErrors,
  type GithubCodeConfig,
  type HostingSettingsView,
  type KeySource,
  type ProjectHostingView,
  type PublishPlan,
  type Slot,
  type Stack,
  type StackAdvice,
  type TestConnectionResult,
  type WorkspaceChoice,
} from '~/lib/team/hosting';
import type { InfraView } from '~/lib/team/infra';
import { isAdminRole } from '~/lib/team/roles';
import { recommendStack, type AppNeeds, type ConnectionsState } from '~/lib/team/stack-advice';
import { hasUsableValue } from '~/lib/team/workspace-keys';

/*
 * The Studio's side of "Where your apps go": the workspace's default stack
 * and connections (admins), each app's own slot choices (owner or admin), and
 * Publish routed slot by slot. Answers carry names, statuses and addresses,
 * never keys.
 */

const HOSTING_KEYS = ['GITHUB_TOKEN', 'DEVR_GITHUB_ORG', 'RAILWAY_API_TOKEN', 'RAILWAY_WORKSPACE_ID'];

export function keySource(env: Record<string, unknown>, name: string): KeySource {
  if (setByEnvironment(env, name)) {
    return 'environment';
  }

  return hasUsableValue(env[name]) ? 'saved' : 'none';
}

export function connectionStatuses(env: Record<string, unknown>): ConnectionStatus[] {
  return CONNECTIONS.map((info) => {
    if (info.comingSoon) {
      return { id: info.id, connected: false, missing: ['Coming soon'] };
    }

    const missing = info.keys.filter((name) => !hasUsableValue(env[name])).map((name) => KEY_LABELS[name] ?? name);

    return { id: info.id, connected: missing.length === 0, missing };
  });
}

const KEY_LABELS: Record<string, string> = {
  GITHUB_TOKEN: 'GitHub token',
  RAILWAY_API_TOKEN: 'Railway token',
  RAILWAY_WORKSPACE_ID: 'Railway workspace ID',
};

/** Providers per slot that can be used right now (working, with their connections in place). */
export function readyProviders(connections: ConnectionStatus[], githubConfigOk: boolean): Record<Slot, string[]> {
  const connected = new Set(connections.filter((item) => item.connected).map((item) => item.id));

  return Object.fromEntries(
    SLOTS.map((slot) => [
      slot,
      (WORKING_PROVIDERS[slot] as readonly string[]).filter((id) => {
        const info = providerInfo(slot, id);

        if (slot === 'code' && id === 'github' && !githubConfigOk) {
          return false;
        }

        return info.needs.every((need) => connected.has(need));
      }),
    ]),
  ) as Record<Slot, string[]>;
}

/** Plain-words reasons a stack can't be used yet (connections missing). */
export function notReady(stack: Stack, ready: Record<Slot, string[]>): string[] {
  const problems: string[] = [];

  for (const slot of SLOTS) {
    if (!ready[slot].includes(stack[slot])) {
      const info = providerInfo(slot, stack[slot]);

      if (!info.comingSoon) {
        problems.push(
          slot === 'code'
            ? 'GitHub isn’t set up yet: connect it and choose where the code goes.'
            : `${info.label} isn’t connected yet. An admin can connect ${info.needs
                .map((need) => CONNECTIONS.find((item) => item.id === need)?.label ?? need)
                .join(' and ')} in Settings → Where your apps go.`,
        );
      }
    }
  }

  return [...new Set(problems)];
}

/** What Pick for me may use: the tested connections, and whether code can go to GitHub. */
export function connectionsState(connections: ConnectionStatus[], githubConfigOk: boolean): ConnectionsState {
  return {
    connected: connections.filter((item) => item.connected).map((item) => item.id),
    githubCodeReady: githubConfigOk,
  };
}

function githubConfigFrom(stored: unknown): { config: GithubCodeConfig; ok: boolean } {
  const validated = validateGithubConfig(stored);

  if (validated.ok) {
    return { config: validated.config, ok: true };
  }

  return { config: { ...DEFAULT_GITHUB_CONFIG, ...((stored as Partial<GithubCodeConfig>) ?? {}) }, ok: false };
}

function environmentPreset(env: Record<string, unknown>): string | null {
  return hasUsableValue(env.DEVR_STACK_PRESET) ? String(env.DEVR_STACK_PRESET).trim() : null;
}

/** Everything an admin's "Where your apps go" page shows. */
export async function hostingSettingsView(store: HostingStore, env: TeamEnv): Promise<HostingSettingsView> {
  const saved = await store.loadWorkspace();
  const github = githubConfigFrom(saved.github);
  const connections = connectionStatuses(env);

  const legacyRailway = infraAvailable(infraConfig(env));

  const resolved = workspaceStack({
    workspaceStack: saved.stack,
    environmentPreset: environmentPreset(env),
    legacyRailway,
  });

  return {
    choice: workspaceChoice({
      saved: saved.choice,
      savedStack: saved.stack,
      environmentPreset: environmentPreset(env),
      legacyRailway,
    }),
    stack: resolved.stack,
    source: resolved.source,
    locked: resolved.source === 'environment',
    github: github.config,
    keys: Object.fromEntries(HOSTING_KEYS.map((name) => [name, keySource(env, name)])),
    connections,
    ready: readyProviders(connections, github.ok),
    githubCodeReady: github.ok && Boolean(connections.find((item) => item.id === 'github')?.connected),
    issues: checkStack(resolved.stack),
    canSave: hasSecretKey(env),
  };
}

function requireAdmin(user: TeamUser) {
  if (!isAdminRole(user.role)) {
    throw new AppError('Only admins can change where apps go.', 403);
  }
}

export type SaveResult = { ok: true; view: HostingSettingsView } | { ok: false; message: string; errors: FieldErrors };

/** Saves how stacks are chosen (Pick for me or a fixed default), the default stack and/or GitHub code settings (admins). */
export async function saveHostingSettings(
  sql: Sql,
  store: HostingStore,
  env: TeamEnv,
  user: TeamUser,
  body: { stack?: unknown; github?: unknown; choice?: unknown },
  meta?: RequestMeta,
): Promise<SaveResult> {
  requireAdmin(user);

  const patch: { stack?: Stack; github?: GithubCodeConfig; choice?: WorkspaceChoice } = {};

  if (body.choice !== undefined) {
    const wanted = cleanChoice(body.choice);

    if (wanted.strategy === 'pick' && environmentPreset(env)) {
      return {
        ok: false,
        message: 'The server’s settings (DEVR_STACK_PRESET) choose the default, so it can’t be changed here.',
        errors: {},
      };
    }

    const saved = await store.loadWorkspace();

    const current = workspaceChoice({
      saved: saved.choice,
      savedStack: saved.stack,
      environmentPreset: environmentPreset(env),
      legacyRailway: infraAvailable(infraConfig(env)),
    });

    patch.choice = { ...current, ...wanted };
  }

  if (body.github !== undefined) {
    const validated = validateGithubConfig(body.github);

    if (!validated.ok) {
      return { ok: false, message: 'Check the highlighted fields.', errors: validated.errors };
    }

    patch.github = validated.config;
  }

  if (body.stack !== undefined) {
    if (environmentPreset(env)) {
      return {
        ok: false,
        message: 'The server’s settings (DEVR_STACK_PRESET) choose the default, so it can’t be changed here.',
        errors: {},
      };
    }

    const stack = completeStack(body.stack);

    for (const slot of SLOTS) {
      if (!isWorkingProvider(slot, stack[slot])) {
        return { ok: false, message: `${providerInfo(slot, stack[slot]).label} is coming soon.`, errors: {} };
      }
    }

    const blocking = checkStack(stack).find((issue) => issue.level === 'error');

    if (blocking) {
      return { ok: false, message: blocking.message, errors: { [blocking.slot]: blocking.message } };
    }

    const saved = await store.loadWorkspace();
    const githubOk = patch.github ? true : validateGithubConfig(saved.github).ok;
    const problems = notReady(stack, readyProviders(connectionStatuses(env), githubOk));

    if (problems.length > 0) {
      return { ok: false, message: problems[0], errors: {} };
    }

    patch.stack = stack;

    // Saving a default stack means using it: a fixed default instead of Pick for me.
    if (!patch.choice) {
      const saved = await store.loadWorkspace();
      patch.choice = {
        ...workspaceChoice({ saved: saved.choice, savedStack: saved.stack, legacyRailway: true }),
        strategy: 'fixed',
      };
    }
  }

  if (patch.choice?.strategy === 'fixed' && !patch.stack) {
    // Switching to a fixed default keeps (and stores) the stack shown as the default.
    const saved = await store.loadWorkspace();

    if (!saved.stack) {
      patch.stack = workspaceStack({
        workspaceStack: saved.stack,
        environmentPreset: environmentPreset(env),
        legacyRailway: infraAvailable(infraConfig(env)),
      }).stack;
    }
  }

  await store.saveWorkspace(patch, user.id);
  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'workspace.hosting',
    target: 'workspace',
    ip: meta?.ip,
    detail: {
      ...(patch.stack ? { stack: patch.stack } : {}),
      ...(patch.github ? { github: 'updated' } : {}),
      ...(patch.choice ? { choice: patch.choice } : {}),
    },
  });

  return { ok: true, view: await hostingSettingsView(store, env) };
}

/** "Test connection" (admins): typed values first, else the saved or server ones. Makes read-only calls. */
export async function testHostingConnection(
  env: TeamEnv,
  user: TeamUser,
  id: unknown,
  body: { secrets?: unknown; github?: unknown },
  transport?: HttpTransport,
): Promise<TestConnectionResult> {
  requireAdmin(user);

  if (!isConnectionId(id)) {
    throw new AppError('Unknown connection.');
  }

  const provider = connectionProvider(id);
  const typed = (body.secrets && typeof body.secrets === 'object' ? body.secrets : {}) as Record<string, unknown>;
  const secrets: Record<string, string> = {};

  for (const name of HOSTING_KEYS) {
    const value = typeof typed[name] === 'string' ? (typed[name] as string).trim() : '';
    secrets[name] = value || (hasUsableValue(env[name]) ? String(env[name]).trim() : '');
  }

  return provider.testConnection({ secrets, github: body.github, transport });
}

/* ---------- one project ---------- */

async function appSlug(sql: Sql, project: { id: string; description: string | null }): Promise<string> {
  const [row] = await sql<{ slug: string }[]>`select slug from studio_apps where project_id = ${project.id}`;

  return (
    row?.slug ??
    (project.description || 'app')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 40)
  );
}

/**
 * Devr Cloud hosts apps on the platform's own accounts (see the edition's platform settings):
 * Devr always picks, from what works now, and nobody chooses or connects anything.
 */
export function platformRunsHosting(env: Record<string, unknown>): boolean {
  return editionName(env) === 'cloud';
}

/** Pick for me's answer for one app, with the workspace's connections. */
export function adviceFor(needs: AppNeeds, env: TeamEnv, githubConfigOk: boolean): StackAdvice {
  const platform = platformRunsHosting(env as Record<string, unknown>);

  // On the platform's accounts, code goes to GitHub only where its own server needs it.
  return recommendStack(needs, connectionsState(connectionStatuses(env), githubConfigOk && !platform), {
    onlyReady: platform,
  });
}

/**
 * The stack an app publishes with. Picked: the recommendation, except that an
 * app already live on its own Railway hosting stays there until someone
 * chooses otherwise. Fixed or chosen: the workspace default with the app's
 * own choices on top.
 */
export function decideStack(input: {
  choice: 'pick' | 'fixed' | 'manual';
  advice: StackAdvice;
  resolved: Stack;
  hasOwnHosting: boolean;
}): Stack {
  if (input.choice !== 'pick') {
    return input.resolved;
  }

  if (input.hasOwnHosting && input.advice.stack.compute !== 'railway') {
    return input.resolved;
  }

  return { ...input.advice.stack };
}

export async function projectHostingView(
  sql: Sql,
  env: TeamEnv,
  project: { id: string; description: string | null },
  canChange: boolean,
  infra: { live: boolean; repoUrl: string | null },
  store: HostingStore = sqlHostingStore(sql),
  preloaded?: AppInputs,
): Promise<ProjectHostingView> {
  const [workspace, own, inputs] = await Promise.all([
    store.loadWorkspace(),
    store.loadProject(project.id),
    preloaded ? Promise.resolve(preloaded) : loadAppInputs(sql, [project.id]).then((all) => all[project.id]),
  ]);

  const github = githubConfigFrom(workspace.github);
  const legacyRailway = infraAvailable(infraConfig(env));

  const resolved = resolveStack({
    workspaceStack: workspace.stack,
    environmentPreset: environmentPreset(env),
    legacyRailway,
    projectOverride: own.override,
    hasOwnHosting: infra.live,
  });

  const workspaceWay = workspaceChoice({
    saved: workspace.choice,
    savedStack: workspace.stack,
    environmentPreset: environmentPreset(env),
    legacyRailway,
  });

  const platform = platformRunsHosting(env as Record<string, unknown>);
  const projectChoice = cleanProjectChoice(own.choice);
  const choice = platform ? 'pick' : effectiveChoice(projectChoice, own.override, workspaceWay.strategy);
  const advice = adviceFor(inputs.needs, env, github.ok);
  const stack = decideStack({ choice, advice, resolved: resolved.stack, hasOwnHosting: infra.live });

  const ready = readyProviders(connectionStatuses(env), github.ok);
  const slug = await appSlug(sql, project);

  let codeWhere: string | null = null;

  if (stack.code === 'github' && !platform) {
    if (stack.compute === 'railway') {
      codeWhere = infra.repoUrl
        ? infra.repoUrl.replace(/^https:\/\/github\.com\//, '')
        : `${infraConfig(env).githubOrg}/${slug}`;
    } else if (github.ok) {
      codeWhere = describeDestination(githubDestination(github.config, slug));
    }
  }

  const issues = checkStack(stack, inputs.facts ?? undefined);

  for (const problem of notReady(stack, ready)) {
    issues.push({
      slot: 'compute',
      level: 'error',
      message: platform ? 'This app’s own server isn’t available right now. Try again later.' : problem,
    });
  }

  // Same message twice (from the stack and from the app's files) reads as noise.
  const unique = issues.filter(
    (issue, index) => issues.findIndex((other) => other.message === issue.message) === index,
  );

  return {
    stack,
    overridden: choice === 'pick' ? [] : resolved.overridden,
    workspace: resolved.workspace,
    choice,
    inherited: platform || (projectChoice === null && choice !== 'manual'),
    mode: platform ? 'auto' : workspaceWay.mode,
    advice,
    needsAnswer: !platform && choice === 'pick' && projectChoice === null && workspaceWay.mode === 'ask' && !infra.live,
    codeWhere,
    ready,
    issues: unique,
    canChange: canChange && !platform,
    github: own.export,
    platformRuns: platform,
  };
}

/** The own-hosting view plus where the project goes. */
export async function withHosting(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  projectKey: unknown,
  view: InfraView,
): Promise<InfraView> {
  const { project, canManage } = await access(sql, user, projectKey);

  return {
    ...view,
    hosting: await projectHostingView(sql, env, project, canManage, {
      live: Boolean(view.infra),
      repoUrl: view.infra?.repoUrl ?? null,
    }),
  };
}

/**
 * One app's own choice (owner or admin): `pick` lets Devr pick for this
 * app, `stack` sets its slots (a full stack or only some; only the slots that
 * differ from the workspace default are kept, so later workspace changes still
 * apply to the rest), `reset` follows the workspace again.
 */
export async function setProjectStack(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  projectKey: unknown,
  body: { stack?: unknown; reset?: unknown; pick?: unknown },
  meta?: RequestMeta,
): Promise<InfraView> {
  const { project, canManage } = await access(sql, user, projectKey);

  if (!canManage) {
    throw new AppError('Only the project owner or an admin can change where this app goes.', 403);
  }

  if (platformRunsHosting(env as Record<string, unknown>)) {
    throw new AppError('Devr decides where apps run; there is nothing to choose.', 403);
  }

  const store = sqlHostingStore(sql);

  let override: Record<string, string> = {};
  let choice: 'pick' | 'manual' | null = null;

  if (body.pick === true) {
    choice = 'pick';
  } else if (body.reset !== true) {
    const wanted = cleanOverride(body.stack);

    for (const slot of SLOTS) {
      const value = wanted[slot];

      if (value !== undefined && !isWorkingProvider(slot, value)) {
        throw new AppError(`${providerInfo(slot, value).label} is coming soon.`);
      }
    }

    const workspace = await store.loadWorkspace();

    const base = workspaceStack({
      workspaceStack: workspace.stack,
      environmentPreset: environmentPreset(env),
      legacyRailway: infraAvailable(infraConfig(env)),
    }).stack;

    const full = completeStack(wanted, base);

    override = Object.fromEntries(SLOTS.filter((slot) => full[slot] !== base[slot]).map((slot) => [slot, full[slot]]));
    choice = 'manual';
  }

  await store.setOverride(project.id, override, choice);
  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'infra.change',
    target: project.id,
    ip: meta?.ip,
    detail: { change: 'stack', stack: override, choice },
  });

  return withHosting(sql, env, user, project.id, await getInfraView(sql, env, user, project.id));
}

/* ---------- publishing ---------- */

export interface PublishHandlers {
  /** Compute on Railway: set up own hosting the first time, publish afterwards. */
  railway(): Promise<void>;

  /** Code on GitHub: queue saving the files. */
  github(): Promise<void>;
}

/**
 * Runs the server-side part of Publish for a plan. The app host part (compute
 * "devr") is done by the browser before this, through /api/apps, exactly
 * as before. Returns what was started.
 */
export async function dispatchPublish(plan: PublishPlan, handlers: PublishHandlers): Promise<string[]> {
  const started: string[] = [];

  if (plan.compute === 'railway-job') {
    await handlers.railway();
    started.push('railway');
  }

  if (plan.code === 'github-job') {
    await handlers.github();
    started.push('github');
  }

  return started;
}

/** Queues saving the code to GitHub. */
export async function requestCodeExport(
  sql: Sql,
  store: HostingStore,
  user: TeamUser,
  project: { id: string; description: string | null },
  githubInput: unknown,
  note: string,
): Promise<void> {
  const validated = validateGithubConfig(githubInput);

  if (!validated.ok) {
    throw new AppError('GitHub isn’t set up yet. An admin can choose where the code goes in Settings.', 409);
  }

  const app = await ensureApp(sql, user, project);
  const destination = githubDestination(validated.config, app.slug);

  await store.updateExport(project.id, {
    status: 'queued',
    where: describeDestination(destination),
    branch: destination.branch,
    error: null,
  });
  await enqueueJob(sql, {
    kind: 'github-export',
    projectId: project.id,
    dedupeKey: `github-export:${project.id}`,
    payload: { destination, message: note || 'Update from Devr' },
    createdBy: user.id,
  });
}

/**
 * POST /api/infra {op:'publish'}: publish by the app's stack. Coming-soon or
 * not-connected choices and incompatible combinations stop here with a reason.
 */
export async function requestStackPublish(
  sql: Sql,
  env: TeamEnv,
  user: TeamUser,
  projectKey: unknown,
  options: { note?: unknown; database?: unknown; acknowledged?: unknown },
  meta?: RequestMeta,
): Promise<InfraView> {
  const { project, canManage } = await access(sql, user, projectKey);

  if (!canManage) {
    throw new AppError('Only the project owner or an admin can publish this app.', 403);
  }

  const current = await getInfraView(sql, env, user, project.id);
  const store = sqlHostingStore(sql);

  // The view already checks the stack against the app's saved files.
  const view = await projectHostingView(sql, env, project, true, {
    live: Boolean(current.infra),
    repoUrl: current.infra?.repoUrl ?? null,
  });

  if (view.needsAnswer) {
    throw new AppError('Choose where this app goes first: use the recommendation or pick another option.', 409);
  }

  if (hasBlockingIssue(view.issues)) {
    throw new AppError(view.issues.find((issue) => issue.level === 'error')!.message, 409);
  }

  // Coming-soon providers throw here, before anything is queued.
  computeProvider(view.stack.compute).publishStep();
  codeProvider(view.stack.code).publishStep();

  const note = typeof options.note === 'string' ? options.note.trim().slice(0, 200) : '';

  await dispatchPublish(publishPlan(view.stack), {
    railway: async () => {
      await requestPublish(
        sql,
        env,
        user,
        project.id,
        { note, database: railwayDatabaseKind(view.stack), acknowledged: options.acknowledged },
        meta,
      );
    },
    github: async () => {
      await requestCodeExport(sql, store, user, project, (await store.loadWorkspace()).github, note);
      await audit(sql, {
        actorId: user.id,
        actorEmail: user.email,
        action: 'infra.change',
        target: project.id,
        ip: meta?.ip,
        detail: { change: 'github-export' },
      });
    },
  });

  return withHosting(sql, env, user, project.id, await getInfraView(sql, env, user, project.id));
}

/* ---------- Apps list ---------- */

export interface AppHostingSummary {
  runsOn: string;
  codeWhere: string | null;
  github: ProjectHostingView['github'];
}

/** Where each app goes, for the Apps list: one query for all apps. */
export async function hostingByApp(
  sql: Sql,
  env: TeamEnv,
  apps: { id: string }[],
): Promise<Record<string, AppHostingSummary>> {
  if (apps.length === 0) {
    return {};
  }

  const rows = await sql<{ app_id: string; project_id: string; slug: string; own: boolean }[]>`
    select a.id as app_id, a.project_id, a.slug,
      exists (select 1 from project_infra i where i.project_id = a.project_id and i.status <> 'deleted') as own
    from studio_apps a where a.id in ${sql(apps.map((app) => app.id))}`;

  const store = sqlHostingStore(sql);

  const [workspace, projects] = await Promise.all([
    store.loadWorkspace(),
    store.loadProjects(rows.map((row) => row.project_id)),
  ]);

  const github = githubConfigFrom(workspace.github);
  const legacyRailway = infraAvailable(infraConfig(env));

  const way = workspaceChoice({
    saved: workspace.choice,
    savedStack: workspace.stack,
    environmentPreset: environmentPreset(env),
    legacyRailway,
  });

  const platform = platformRunsHosting(env as Record<string, unknown>);

  const choices = Object.fromEntries(
    rows.map((row) => {
      const own = projects[row.project_id];
      return [
        row.project_id,
        platform ? 'pick' : effectiveChoice(cleanProjectChoice(own?.choice), own?.override, way.strategy),
      ];
    }),
  );

  // Only apps that Devr picks for need their files read.
  const inputs = await loadAppInputs(
    sql,
    rows.filter((row) => choices[row.project_id] === 'pick').map((row) => row.project_id),
  );

  return Object.fromEntries(
    rows.map((row) => {
      const own = projects[row.project_id];

      const resolved = resolveStack({
        workspaceStack: workspace.stack,
        environmentPreset: environmentPreset(env),
        legacyRailway,
        projectOverride: own?.override,
        hasOwnHosting: row.own,
      });

      const picked = inputs[row.project_id];

      const stack = picked
        ? decideStack({
            choice: 'pick',
            advice: adviceFor(picked.needs, env, github.ok),
            resolved: resolved.stack,
            hasOwnHosting: row.own,
          })
        : resolved.stack;
      const codeWhere =
        !platform && stack.code === 'github' && stack.compute !== 'railway' && github.ok
          ? describeDestination(githubDestination(github.config, row.slug))
          : null;

      return [
        row.app_id,
        { runsOn: providerInfo('compute', stack.compute).label, codeWhere, github: own?.export ?? null },
      ];
    }),
  );
}

export type { ConnectionId };
