import { appliedAfter, checkMigrations, explainFinding, migrationFilesFrom } from '../../team/migration-safety.ts';
import type { InfraConfig } from './config.ts';
import { InfraError, safeMessage } from './errors.ts';
import { commitFilesFromSnapshot, type GitHubClient } from './github.ts';
import { opaqueRef, randomSecret } from './http.ts';
import type { Job, JobHandlers } from './jobs.ts';
import { doneResult, once, type OperationStore } from './operations.ts';
import {
  FAILED_DEPLOYMENT_STATUSES,
  FINAL_DEPLOYMENT_STATUSES,
  markerFor,
  railwayProjectName,
  type RailwayProvider,
  type ResourceScope,
} from './railway.ts';
import {
  commitMessageFrom,
  type CustomDomainEntry,
  type DatabaseKind,
  type InfraRow,
  type InfraStore,
} from './store.ts';

/*
 * What the worker does for each job. Per project, on first Publish:
 *
 *   repo         GitHub repo <org>/<slug> with main (first version) and dev
 *   database     Railway project devr-<slug> (marker in its description),
 *                environments production + dev, a database service with its
 *                own disk and password in each environment
 *   deploying    app service from the repo: main → production, dev → dev,
 *                variables per environment (DATABASE_URL references the
 *                database), a Railway address for each
 *   live         the production deployment succeeded
 *
 * Every creating step goes through once(), so a crash or timeout at any point
 * is resumed by reconciling, never by creating a second copy.
 */

export const APP_SERVICE = 'app';
export const APP_PORT = 8080;
export const DEPLOY_WATCH_MS = 15_000;
export const DEPLOY_WATCH_LIMIT_MS = 30 * 60_000;
export const ARCHIVE_GRACE_MS = 7 * 24 * 60 * 60_000;

interface DatabaseTemplate {
  service: string;
  image: string;
  mountPath: string;

  /** Variable that proves the database was configured (its password). */
  secretVariable: string;
  variables(password: string): Record<string, string>;

  /** Variables the app gets, referencing the database service. */
  appVariables: Record<string, string>;
  configure?: Record<string, unknown>;
}

/* Railway reference variables (`${{Service.NAME}}`) are resolved by Railway at deploy time. */
export const DATABASE_TEMPLATES: Record<Exclude<DatabaseKind, 'none'>, DatabaseTemplate> = {
  postgres: {
    service: 'Postgres',
    image: 'ghcr.io/railwayapp-templates/postgres-ssl:17',
    mountPath: '/var/lib/postgresql/data',
    secretVariable: 'POSTGRES_PASSWORD',
    variables: (password) => ({
      POSTGRES_USER: 'devr',
      POSTGRES_PASSWORD: password,
      POSTGRES_DB: 'app',
      PGDATA: '/var/lib/postgresql/data/pgdata',
      DATABASE_URL:
        'postgresql://${{POSTGRES_USER}}:${{POSTGRES_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:5432/${{POSTGRES_DB}}',
    }),
    appVariables: { DATABASE_URL: '${{Postgres.DATABASE_URL}}' },
  },
  mysql: {
    service: 'MySQL',
    image: 'mysql:8.4',
    mountPath: '/var/lib/mysql',
    secretVariable: 'MYSQL_ROOT_PASSWORD',
    variables: (password) => ({
      MYSQL_ROOT_PASSWORD: password,
      MYSQL_DATABASE: 'app',
      MYSQL_URL: 'mysql://root:${{MYSQL_ROOT_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:3306/${{MYSQL_DATABASE}}',
    }),
    appVariables: { DATABASE_URL: '${{MySQL.MYSQL_URL}}', MYSQL_URL: '${{MySQL.MYSQL_URL}}' },
  },
  mongo: {
    service: 'MongoDB',
    image: 'mongo:7',
    mountPath: '/data/db',
    secretVariable: 'MONGO_INITDB_ROOT_PASSWORD',
    variables: (password) => ({
      MONGO_INITDB_ROOT_USERNAME: 'devr',
      MONGO_INITDB_ROOT_PASSWORD: password,
      MONGO_URL:
        'mongodb://${{MONGO_INITDB_ROOT_USERNAME}}:${{MONGO_INITDB_ROOT_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:27017',
    }),
    appVariables: { DATABASE_URL: '${{MongoDB.MONGO_URL}}', MONGO_URL: '${{MongoDB.MONGO_URL}}' },
  },
  redis: {
    service: 'Redis',
    image: 'redis:7',
    mountPath: '/data',
    secretVariable: 'REDIS_PASSWORD',
    variables: (password) => ({
      REDIS_PASSWORD: password,
      REDIS_URL: 'redis://default:${{REDIS_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:6379',
    }),
    appVariables: { REDIS_URL: '${{Redis.REDIS_URL}}' },
    configure: {
      startCommand: '/bin/sh -c "exec redis-server --requirepass \\"$REDIS_PASSWORD\\" --appendonly yes --dir /data"',
    },
  },
};

export interface Providers {
  railway: RailwayProvider;
  github: GitHubClient;
  config: InfraConfig;
}

export interface ProvisionDeps {
  store: InfraStore;
  operations: OperationStore;

  /** Built per job from the current keys (an admin may change them at any time). */
  providers: () => Promise<Providers>;
  now?: () => number;

  /**
   * Variables an app needs for connections to people's tools (DEVR_CONNECTIONS_URL,
   * DEVR_APP_KEY), or {} when it declares none. See app/lib/.server/connections/app-key.ts.
   */
  connectionVariables?: (projectId: string, env: 'dev' | 'prod') => Promise<Record<string, string>>;
}

interface EnvironmentPlan {
  name: 'production' | 'dev';
  id: string;
  branch: 'main' | 'dev';
}

export function repoDescription(projectId: string): string {
  return `Built with Devr · ${markerFor(projectId)}`;
}

function projectOf(job: Job): string {
  if (!job.projectId) {
    throw new InfraError('invalid', 'This task has no project.');
  }

  return job.projectId;
}

function repoOf(infra: InfraRow): { owner: string; name: string } {
  if (!infra.repoOwner || !infra.repoName) {
    throw new InfraError('not_found', 'This app has no code repository yet. Publish it first.');
  }

  return { owner: infra.repoOwner, name: infra.repoName };
}

function scopeOf(infra: InfraRow, environment: 'production' | 'dev'): ResourceScope {
  const environmentId = environment === 'production' ? infra.railwayProdEnvId : infra.railwayDevEnvId;

  if (!infra.railwayProjectId || !environmentId || !infra.railwayAppServiceId) {
    throw new InfraError('not_found', 'This app is not set up on its own server yet.');
  }

  return { projectId: infra.railwayProjectId, environmentId, serviceId: infra.railwayAppServiceId };
}

/** A free repository name: the slug, or the slug with a number when another repo already has it. */
async function pickRepoName(github: GitHubClient, owner: string, slug: string, projectId: string): Promise<string> {
  const base = slug.replace(/[^A-Za-z0-9_.-]+/g, '-').slice(0, 80) || 'app';

  for (let index = 1; index <= 20; index++) {
    const candidate = index === 1 ? base : `${base}-${index}`;
    const existing = await github.getRepo(owner, candidate);

    if (!existing || (!existing.archived && existing.description?.includes(markerFor(projectId)))) {
      return candidate;
    }
  }

  throw new InfraError('conflict', `Too many code repositories named “${base}” already exist in ${owner}.`);
}

export function createProvisionHandlers(deps: ProvisionDeps): JobHandlers {
  const { store, operations } = deps;
  const now = deps.now ?? Date.now;

  async function requireInfra(projectId: string): Promise<InfraRow | null> {
    const infra = await store.load(projectId);

    if (!infra || infra.status === 'deleted') {
      return null;
    }

    return infra;
  }

  async function watchLater(projectId: string, startedAt = now()) {
    await store.enqueue({
      kind: 'watch-deploy',
      projectId,
      dedupeKey: `watch:${projectId}`,
      delayMs: DEPLOY_WATCH_MS,
      payload: { startedAt },
    });
  }

  /** Commits the project's latest files (or the given snapshot of them) to dev. Returns the dev commit. */
  async function syncDev(infra: InfraRow, github: GitHubClient, message: string, snapshot?: unknown) {
    const repo = repoOf(infra);
    const files = commitFilesFromSnapshot(snapshot ?? (await store.snapshot(infra.projectId)));
    const result = await github.commitFiles(repo.owner, repo.name, 'dev', files, message);

    if (result.changed || infra.devSha !== result.sha) {
      await store.update(infra.projectId, { devSha: result.sha });
    }

    return result;
  }

  async function connectionVariablesFor(projectId: string, environment: 'production' | 'dev') {
    return (await deps.connectionVariables?.(projectId, environment === 'production' ? 'prod' : 'dev')) ?? {};
  }

  /** Sets the connection variables when the app started declaring connections after it was set up. */
  async function applyConnectionVariables(infra: InfraRow, railway: RailwayProvider) {
    if (!deps.connectionVariables) {
      return;
    }

    for (const environment of ['production', 'dev'] as const) {
      if (
        !infra.railwayAppServiceId ||
        !(environment === 'production' ? infra.railwayProdEnvId : infra.railwayDevEnvId)
      ) {
        continue;
      }

      const scope = scopeOf(infra, environment);
      const wanted = await connectionVariablesFor(infra.projectId, environment);

      if (!Object.keys(wanted).length) {
        continue;
      }

      const current = await railway.getVariables(scope);

      if (Object.entries(wanted).some(([name, value]) => current[name] !== value)) {
        await railway.upsertVariables(scope, wanted);
      }
    }
  }

  /** Stops the running deployments; the hosting project, its database and its data stay. */
  async function stopServers(infra: InfraRow, { skipUnreadable }: { skipUnreadable: boolean }) {
    if (!infra.railwayAppServiceId) {
      return;
    }

    const { railway } = await deps.providers();

    for (const environment of ['production', 'dev'] as const) {
      const latest = await railway.latestDeployment(scopeOf(infra, environment)).catch((error: unknown) => {
        if (skipUnreadable) {
          return null;
        }

        throw error;
      });

      if (latest && !['REMOVED', 'REMOVING', 'FAILED', 'CRASHED', 'SKIPPED'].includes(latest.status)) {
        await railway.stopDeployment(latest.id);
      }
    }
  }

  return {
    async provision(job, context) {
      const projectId = projectOf(job);
      const infra = await requireInfra(projectId);

      if (!infra || infra.status === 'live' || infra.status === 'archived') {
        return;
      }

      const { railway, github, config } = await deps.providers();
      const marker = markerFor(projectId);

      const step = (name: string, create: () => Promise<string>, recover?: () => Promise<string | null>) =>
        once(operations, projectId, name, create, recover, {
          // Services are looked up by name inside our own Railway project, so “not there” is certain.
          absentMeansNotCreated: name === 'app-service' || name === 'database',
        });

      // Nothing is created for a project without files.
      const snapshot = await store.snapshot(projectId);
      const files = commitFilesFromSnapshot(snapshot);

      await store.update(projectId, { status: 'provisioning', stage: 'repo', lastError: null });

      /* 1. Code repository: main holds the first version, dev is where build turns go. */
      let owner = infra.repoOwner ?? config.githubOrg;

      // The admin changed where code goes before this app went live: move its repository there.
      if (
        infra.repoOwner &&
        infra.repoName &&
        infra.repoOwner.toLowerCase() !== config.githubOrg.toLowerCase() &&
        !(await doneResult(operations, projectId, 'app-service'))
      ) {
        const movedRepo = await moveRepo(github, infra.repoOwner, config.githubOrg, infra.repoName, marker);

        if (!movedRepo) {
          throw new InfraError(
            'reconciliation_required',
            `Devr couldn’t find this app’s code repository in ${infra.repoOwner} to move it. An admin needs to check it.`,
          );
        }

        // The repo step's record now points at the repository's new home.
        await operations.markDone(projectId, 'repo', movedRepo);
        owner = config.githubOrg;
        await store.update(projectId, { repoOwner: owner });
      }

      const repoName = infra.repoName ?? (await pickRepoName(github, owner, infra.slug, projectId));

      if (!infra.repoName) {
        // Recorded before the side effect, so recovery knows which name to look for.
        await store.update(projectId, { repoOwner: owner, repoName });
      }

      const createRepo = async () =>
        (
          await github.createRepo(owner, repoName, {
            description: repoDescription(projectId),
            ownerKind: config.githubOwnerKind,
          })
        ).fullName;

      /*
       * Recovery: adopt the repo if it carries our marker. If it provably does not
       * exist, creating it now is safe: GitHub names are unique, so this can never
       * make a second copy. A repo with that name that isn't ours needs a person.
       */
      const fullName = await step('repo', createRepo, async () => {
        const repo = await github.getRepo(owner, repoName);

        if (!repo) {
          return createRepo();
        }

        return repo.description?.includes(marker) ? repo.fullName : null;
      });

      await store.update(projectId, { repoUrl: `https://github.com/${fullName}` });

      const first = await github.commitFiles(owner, repoName, 'main', files, 'First version from Devr');

      // The live database starts empty, so the first version's migrations can't lose anything: record them.
      await store.update(projectId, {
        appliedMigrations: appliedAfter(infra.appliedMigrations, migrationFilesFrom(snapshot)),
      });

      await step(
        'dev-branch',
        async () => {
          await github.createBranch(owner, repoName, 'dev', first.sha);
          return 'dev';
        },
        async () => ((await github.branchSha(owner, repoName, 'dev')) ? 'dev' : null),
      );
      await store.update(projectId, { devSha: first.sha, liveSha: first.sha });
      await context.heartbeat();

      /* 2. Hosting project, environments and database. */
      await store.update(projectId, { stage: 'database' });

      const railwayProjectId = await step(
        'railway-project',
        () => railway.createProject(railwayProjectName(infra.slug), marker),
        () => railway.findProject(marker),
      );
      await store.update(projectId, { railwayProjectId });

      const project = await railway.assertOwned(railwayProjectId, marker);
      const prodEnvId = project.environments.find((environment) => environment.name === 'production')?.id;

      if (!prodEnvId) {
        throw new InfraError('provider', 'The hosting project has no production environment.');
      }

      const devEnvId = await step(
        'environment:dev',
        () => railway.createEnvironment(railwayProjectId, 'dev'),
        () => railway.findEnvironment(railwayProjectId, 'dev'),
      );
      await store.update(projectId, { railwayProdEnvId: prodEnvId, railwayDevEnvId: devEnvId });

      const environments: EnvironmentPlan[] = [
        { name: 'production', id: prodEnvId, branch: 'main' },
        { name: 'dev', id: devEnvId, branch: 'dev' },
      ];

      const template = infra.dbKind === 'none' ? null : DATABASE_TEMPLATES[infra.dbKind];

      if (template) {
        const dbServiceId = await step(
          'database',
          () => railway.createImageService(railwayProjectId, template.service, template.image),
          () => railway.findService(railwayProjectId, template.service),
        );
        await store.update(projectId, { railwayDbServiceId: dbServiceId });

        for (const environment of environments) {
          const scope = { projectId: railwayProjectId, environmentId: environment.id, serviceId: dbServiceId };

          await step(
            `database-disk:${environment.name}`,
            () => railway.createVolume(scope, template.mountPath),
            () => railway.findVolume(scope, template.mountPath),
          );

          const configure = async () => {
            await railway.upsertVariables(scope, template.variables(randomSecret()));
            return 'set';
          };

          /*
           * The password must be set exactly once: a database keeps the first one
           * it starts with. Recovery redoes it only when it is provably missing.
           */
          await step(`database-settings:${environment.name}`, configure, async () =>
            (await railway.getVariables(scope))[template.secretVariable] ? 'set' : configure(),
          );

          if (template.configure) {
            await railway.configureService(scope, template.configure);
          }

          await step(
            `database-start:${environment.name}`,
            () => railway.deploy(scope),
            async () => (await railway.latestDeployment(scope))?.id ?? railway.deploy(scope),
          );
        }

        await context.heartbeat();
      }

      /* 3. The app itself, deployed from the repo. */
      await store.update(projectId, { stage: 'deploying' });

      const appServiceId = await step(
        'app-service',
        () => railway.createRepoService(railwayProjectId, APP_SERVICE, fullName, 'main'),
        () => railway.findService(railwayProjectId, APP_SERVICE),
      );
      await store.update(projectId, { railwayAppServiceId: appServiceId });

      for (const environment of environments) {
        const scope = { projectId: railwayProjectId, environmentId: environment.id, serviceId: appServiceId };

        await railway.connectBranch(scope, fullName, environment.branch);
        await railway.upsertVariables(scope, {
          PORT: String(APP_PORT),
          NODE_ENV: 'production',
          DEVR_ENV: environment.name === 'production' ? 'production' : 'dev',
          ...(template?.appVariables ?? {}),
          ...(await connectionVariablesFor(projectId, environment.name)),
        });

        const url = await railway.serviceDomain(scope, APP_PORT);
        await store.update(projectId, environment.name === 'production' ? { liveUrl: url } : { devUrl: url });

        await step(
          `app-start:${environment.name}`,
          () => railway.deploy(scope),
          async () => (await railway.latestDeployment(scope))?.id ?? railway.deploy(scope),
        );
      }

      await store.update(projectId, { deployStatus: 'DEPLOYING' });
      await watchLater(projectId);
    },

    /** Waits for the production deployment; reschedules itself until it settles. */
    async 'watch-deploy'(job) {
      const projectId = projectOf(job);
      const infra = await requireInfra(projectId);

      if (!infra || infra.status === 'archived' || !infra.railwayAppServiceId) {
        return undefined;
      }

      const { railway } = await deps.providers();
      const latest = await railway.latestDeployment(scopeOf(infra, 'production'));
      const startedAt = typeof job.payload.startedAt === 'number' ? job.payload.startedAt : now();

      if (!latest || !FINAL_DEPLOYMENT_STATUSES.has(latest.status)) {
        if (now() - startedAt > DEPLOY_WATCH_LIMIT_MS) {
          await store.update(projectId, {
            deployStatus: latest?.status ?? 'UNKNOWN',
            lastError: 'Deploying is taking longer than usual. Check the app’s page for progress.',
          });
          return undefined;
        }

        await store.update(projectId, { deployStatus: latest?.status ?? 'DEPLOYING' });

        return { rescheduleMs: DEPLOY_WATCH_MS };
      }

      if (latest.status === 'SUCCESS') {
        await store.update(projectId, {
          status: 'live',
          stage: 'live',
          deployStatus: 'SUCCESS',
          lastError: null,
          liveAt: infra.liveAt ?? new Date(now()).toISOString(),
        });
        return undefined;
      }

      await store.update(projectId, {
        status: infra.status === 'provisioning' ? 'live' : infra.status,
        stage: 'live',
        deployStatus: latest.status,
        lastError: FAILED_DEPLOYMENT_STATUSES.has(latest.status)
          ? 'The latest version didn’t start. Open the app’s page to see what went wrong, or ask Devr to fix it.'
          : null,
      });

      return undefined;
    },

    /** One commit on dev per finished build turn (debounced by the queue). */
    async 'sync-dev'(job) {
      const projectId = projectOf(job);
      const infra = await requireInfra(projectId);

      if (
        !infra ||
        infra.status === 'archived' ||
        infra.pausedAt ||
        !(await doneResult(operations, projectId, 'dev-branch'))
      ) {
        return;
      }

      const { github } = await deps.providers();
      const messageId = typeof job.payload.messageId === 'string' ? job.payload.messageId : null;
      await syncDev(infra, github, commitMessageFrom(await store.requestText(projectId, messageId)));
    },

    /** Publish: the latest files go to dev, then dev goes to main; production redeploys from main. */
    async publish(job) {
      const projectId = projectOf(job);
      const infra = await requireInfra(projectId);

      if (!infra || infra.status === 'archived' || infra.pausedAt) {
        return;
      }

      if (infra.status !== 'live' && infra.status !== 'needs_attention') {
        throw new InfraError('temporary', 'This app is still being set up.', { retryable: true });
      }

      const { github, railway } = await deps.providers();
      const repo = repoOf(infra);

      await applyConnectionVariables(infra, railway);

      const note = typeof job.payload.note === 'string' && job.payload.note.trim() ? job.payload.note.trim() : null;

      /*
       * Last line of defence for people's data: the files may have changed since
       * the person pressed Publish. A database update that would lose data only
       * goes live if they confirmed that exact migration.
       */
      const snapshot = await store.snapshot(projectId);
      const migrations = migrationFilesFrom(snapshot);
      const check = checkMigrations(migrations, infra.appliedMigrations, infra.liveAt);

      const confirmed = new Set(
        Array.isArray(job.payload.acknowledged)
          ? job.payload.acknowledged.filter((item) => typeof item === 'string')
          : [],
      );

      const unconfirmed = check.findings.filter((finding) => !confirmed.has(finding.migration));

      if (unconfirmed.length > 0) {
        throw new InfraError(
          'invalid',
          `Publishing stopped to protect your data. ${explainFinding(unconfirmed[0])} Open Publish to review it.`,
        );
      }

      await syncDev(infra, github, commitMessageFrom(note ?? (await store.requestText(projectId, null))), snapshot);

      const published = await github.promote(repo.owner, repo.name, 'dev', 'main', commitMessageFrom(note, 'Publish'));
      await store.update(projectId, {
        liveSha: published.sha,
        lastError: null,
        appliedMigrations: appliedAfter(infra.appliedMigrations, migrations),
      });

      if (published.changed) {
        await store.update(projectId, { deployStatus: 'DEPLOYING' });
        await watchLater(projectId);
      }
    },

    async redeploy(job) {
      const projectId = projectOf(job);
      const infra = await requireInfra(projectId);

      if (!infra || infra.status === 'archived' || infra.pausedAt) {
        return;
      }

      const environment = job.payload.environment === 'dev' ? 'dev' : 'production';
      const scope = scopeOf(infra, environment);
      const { railway } = await deps.providers();
      const latest = await railway.latestDeployment(scope);

      if (latest && latest.status !== 'REMOVED') {
        await railway.redeploy(latest.id);
      } else {
        await railway.deploy(scope);
      }

      if (environment === 'production') {
        await store.update(projectId, { deployStatus: 'DEPLOYING' });
        await watchLater(projectId);
      }
    },

    /** Goes back to an earlier production deployment, and puts main back to that version's code. */
    async rollback(job) {
      const projectId = projectOf(job);
      const infra = await requireInfra(projectId);

      if (!infra || infra.status === 'archived' || infra.pausedAt) {
        return;
      }

      const ref = typeof job.payload.ref === 'string' ? job.payload.ref : '';
      const scope = scopeOf(infra, 'production');
      const { railway, github } = await deps.providers();
      const deployments = await railway.deployments(scope, 20);

      let target = null;

      for (const deployment of deployments) {
        if ((await opaqueRef(projectId, deployment.id)) === ref) {
          target = deployment;
          break;
        }
      }

      if (!target || FAILED_DEPLOYMENT_STATUSES.has(target.status)) {
        throw new InfraError('invalid', 'That version can’t be restored. Pick one that ran successfully.');
      }

      await railway.rollback(target.id);

      if (target.commitHash && /^[0-9a-f]{40}$/.test(target.commitHash)) {
        const repo = repoOf(infra);
        const when = new Date(target.createdAt).toISOString().slice(0, 16).replace('T', ' ');

        try {
          const reverted = await github.revertTo(
            repo.owner,
            repo.name,
            'main',
            target.commitHash,
            `Roll back to the version from ${when} UTC`,
          );
          await store.update(projectId, { liveSha: reverted.sha });
        } catch (error) {
          // The old version runs again either way; main only lags until the next Publish.
          if (!(error instanceof InfraError && error.code === 'not_found')) {
            throw error;
          }
        }
      }

      await store.update(projectId, { deployStatus: 'DEPLOYING', lastError: null });
      await watchLater(projectId);
    },

    async 'add-domain'(job) {
      const projectId = projectOf(job);
      const infra = await requireInfra(projectId);
      const domain = typeof job.payload.domain === 'string' ? job.payload.domain.toLowerCase() : '';

      if (!infra || infra.status === 'archived' || !isValidDomain(domain)) {
        return;
      }

      const scope = scopeOf(infra, 'production');
      const { railway } = await deps.providers();

      const id = await once(
        operations,
        projectId,
        `domain:${domain}`,
        async () => (await railway.createCustomDomain(scope, domain, APP_PORT)).id,
        async () => (await railway.findCustomDomain(scope, domain))?.id ?? null,
      );

      const created = await railway.customDomain(scope.projectId, id);

      const entry: CustomDomainEntry = {
        domain: created.domain,
        records: created.records,
        addedAt: new Date(now()).toISOString(),
      };
      await store.update(projectId, {
        customDomains: [...infra.customDomains.filter((item) => item.domain !== domain), entry],
      });
    },

    /** Stops the app's servers (data is kept), then schedules removal after the grace period. */
    async archive(job) {
      const projectId = projectOf(job);
      const infra = await requireInfra(projectId);

      if (!infra || infra.status !== 'archived') {
        return;
      }

      await stopServers(infra, { skipUnreadable: true });

      const deleteAfter = infra.deleteAfter ? Date.parse(infra.deleteAfter) : now() + ARCHIVE_GRACE_MS;
      await store.enqueue({
        kind: 'delete-project',
        projectId,
        dedupeKey: `delete:${projectId}`,
        delayMs: Math.max(0, deleteAfter - now()),
      });
    },

    /** Stops a paused app's servers. Started again by a redeploy once the pause is over. */
    async pause(job) {
      const infra = await requireInfra(projectOf(job));

      if (infra?.pausedAt && infra.status === 'live') {
        await stopServers(infra, { skipUnreadable: false });
        await store.update(infra.projectId, { deployStatus: 'REMOVED' });
      }
    },

    /** Removes the hosting project (only if its marker is ours) and archives the repo. */
    async 'delete-project'(job) {
      const projectId = projectOf(job);
      const infra = await requireInfra(projectId);

      // Restored in the meantime, or already gone.
      if (!infra || infra.status !== 'archived') {
        return undefined;
      }

      if (infra.deleteAfter && Date.parse(infra.deleteAfter) > now()) {
        return { rescheduleMs: Date.parse(infra.deleteAfter) - now() };
      }

      const marker = markerFor(projectId);
      const { railway, github } = await deps.providers();
      const railwayProjectId = infra.railwayProjectId ?? (await doneResult(operations, projectId, 'railway-project'));
      const started = await operations.get(projectId, 'railway-project');

      if (!railwayProjectId && started) {
        // Creation was interrupted: find it by marker before deciding there is nothing to delete.
        const found = await railway.findProject(marker);

        if (found) {
          await railway.deleteProject(found, marker);
        }
      } else if (railwayProjectId) {
        await once(
          operations,
          projectId,
          'delete',
          async () => {
            await railway.deleteProject(railwayProjectId, marker);
            return 'deleted';
          },
          async () => {
            // Still there and still ours: deleting again is safe. Gone: done.
            if ((await railway.findProject(marker)) === null) {
              return 'deleted';
            }

            await railway.deleteProject(railwayProjectId, marker);

            return 'deleted';
          },
        );
      }

      // Verify, never assume: the project must be gone before the record is released.
      if ((await railway.findProject(marker)) !== null) {
        return { rescheduleMs: 30_000 };
      }

      if (infra.repoOwner && infra.repoName) {
        const repo = await github.getRepo(infra.repoOwner, infra.repoName).catch(() => null);

        if (repo && !repo.archived && repo.description?.includes(marker)) {
          await github.archiveRepo(infra.repoOwner, infra.repoName);
        }
      }

      await operations.clear(projectId);
      await store.update(projectId, {
        status: 'deleted',
        railwayProjectId: null,
        railwayProdEnvId: null,
        railwayDevEnvId: null,
        railwayAppServiceId: null,
        railwayDbServiceId: null,
        devUrl: null,
        liveUrl: null,
        deployStatus: null,
        lastError: null,
      });

      return undefined;
    },
  };
}

/** Records why a job gave up, in words a person can act on. Setup failures mark the app as needing attention. */
export async function recordJobFailure(store: InfraStore, job: Job, message: string): Promise<void> {
  if (!job.projectId) {
    return;
  }

  const infra = await store.load(job.projectId);

  if (!infra || infra.status === 'deleted') {
    return;
  }

  await store.update(job.projectId, {
    lastError: message,
    ...(job.kind === 'provision' ? { status: 'needs_attention' as const } : {}),
  });
}

export function isValidDomain(value: string): boolean {
  return (
    value.length <= 253 &&
    /^(?=.{1,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/.test(value) &&
    !value.endsWith('.railway.app') &&
    !value.endsWith('.up.railway.app')
  );
}

export { safeMessage };

/**
 * Moves our repository (proved by its marker) to the new owner and waits until GitHub shows it there.
 * Returns its new full name, or null when there is nothing of ours to move (a new one is then created).
 */
async function moveRepo(
  github: GitHubClient,
  from: string,
  to: string,
  name: string,
  marker: string,
): Promise<string | null> {
  const already = await github.getRepo(to, name);

  if (already?.description?.includes(marker)) {
    return already.fullName;
  }

  const current = await github.getRepo(from, name);

  if (!current?.description?.includes(marker)) {
    return null;
  }

  await github.transferRepo(from, name, to);

  for (let attempt = 0; attempt < 15; attempt++) {
    const moved = await github.getRepo(to, name);

    if (moved?.description?.includes(marker)) {
      return moved.fullName;
    }

    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  throw new InfraError('temporary', 'GitHub is still moving the code repository. Try again in a minute.', {
    retryable: true,
  });
}
