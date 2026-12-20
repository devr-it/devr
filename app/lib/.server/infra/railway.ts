import { InfraError, refuseRedirect } from './errors.ts';
import { consoleLogger, readJson, realSleep, type HttpTransport, type InfraLogger, type Sleep } from './http.ts';

/*
 * Railway, through its public GraphQL API (v2):
 *
 * - Ownership is proven by a marker in the project description
 *   (`devr-project:<id>`), never by the name. Anything that changes or
 *   deletes a project checks the marker first.
 * - Provider messages, request variables, headers and tokens are never logged
 *   or returned; errors carry a short, safe message only.
 * - Every request has a 30-second timeout. Only read queries and idempotent
 *   upserts are retried inside the client; other mutations are left to the
 *   caller, which reconciles through once() instead of retrying blindly.
 *
 * Infrastructure ids enter only from trusted server code (the project_infra
 * row). Never expose this class to the browser or as an AI tool.
 */

export const RAILWAY_API = 'https://backboard.railway.com/graphql/v2';

export interface ResourceScope {
  projectId: string;
  environmentId: string;
  serviceId: string;
}

export interface NamedNode {
  id: string;
  name: string;
}

export interface RailwayProject {
  id: string;
  name: string;
  description: string | null;
  services: NamedNode[];
  environments: NamedNode[];
}

export type DeploymentStatus =
  | 'BUILDING'
  | 'DEPLOYING'
  | 'SUCCESS'
  | 'FAILED'
  | 'CRASHED'
  | 'REMOVED'
  | 'REMOVING'
  | 'SLEEPING'
  | 'SKIPPED'
  | 'WAITING'
  | 'QUEUED'
  | 'INITIALIZING'
  | 'NEEDS_APPROVAL'
  | string;

export interface Deployment {
  id: string;
  status: DeploymentStatus;
  createdAt: string;
  commitHash: string | null;
  commitMessage: string | null;
}

export interface DnsRecord {
  type: string;
  host: string;
  value: string;
  status: string;
}

export interface CustomDomain {
  id: string;
  domain: string;
  records: DnsRecord[];
}

export interface LogLine {
  at: string | null;
  message: string;
  severity: string | null;
}

/** Statuses after which a deployment will not change on its own. */
export const FINAL_DEPLOYMENT_STATUSES = new Set(['SUCCESS', 'FAILED', 'CRASHED', 'REMOVED', 'SKIPPED']);
export const FAILED_DEPLOYMENT_STATUSES = new Set(['FAILED', 'CRASHED']);

export const markerFor = (projectId: string) => `devr-project:${projectId}`;

/** Railway project name: display only. Ownership is always proven by the marker. */
export function railwayProjectName(slug: string): string {
  const clean = slug
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  return `devr-${clean || 'app'}`;
}

const KNOWN_CODES = new Set([
  'GRAPHQL_PARSE_FAILED',
  'GRAPHQL_VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'BAD_USER_INPUT',
  'NOT_FOUND',
]);

const RETRY_SAFE_MUTATIONS = new Set(['variableCollectionUpsert', 'serviceInstanceUpdate', 'deploymentTriggerUpdate']);

const TEMPORARY_STATUSES = new Set([429, 502, 503, 504]);

/* ---------- tiny validators (no schema library, so the worker needs no extra packages) ---------- */

function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InfraError('provider', `The hosting provider sent an unexpected answer (${what}).`);
  }

  return value as Record<string, unknown>;
}

function str(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value) {
    throw new InfraError('provider', `The hosting provider sent an unexpected answer (${what}).`);
  }

  return value;
}

function optStr(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function edges(value: unknown, what: string): Record<string, unknown>[] {
  const connection = record(value, what);

  if (!Array.isArray(connection.edges)) {
    throw new InfraError('provider', `The hosting provider sent an unexpected answer (${what}).`);
  }

  return connection.edges.map((edge) => record(record(edge, what).node, what));
}

function named(value: unknown, what: string): NamedNode[] {
  return edges(value, what).map((node) => ({ id: str(node.id, what), name: str(node.name, what) }));
}

function confirmed(value: unknown, what: string) {
  if (value !== true) {
    throw new InfraError('provider', `The hosting provider did not confirm ${what}.`);
  }
}

export interface RailwayOptions {
  token: string;
  workspaceId: string;
  transport?: HttpTransport;
  sleep?: Sleep;
  logger?: InfraLogger;
  timeoutMs?: number;

  /** Extra attempts for read queries and idempotent upserts. */
  retries?: number;
}

export class RailwayProvider {
  readonly #token: string;
  readonly #workspaceId: string;
  readonly #transport: HttpTransport;
  readonly #sleep: Sleep;
  readonly #logger: InfraLogger;
  readonly #timeoutMs: number;
  readonly #retries: number;

  constructor(options: RailwayOptions) {
    if (!options.token || !options.workspaceId) {
      throw new InfraError('configuration', 'Railway is not connected. An admin can add it in Workspace keys.');
    }

    this.#token = options.token;
    this.#workspaceId = options.workspaceId;
    this.#transport = options.transport ?? ((input, init) => fetch(input, init));
    this.#sleep = options.sleep ?? realSleep;
    this.#logger = options.logger ?? consoleLogger;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#retries = options.retries ?? 2;
  }

  async #query(query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> {
    const isRead = query.trimStart().startsWith('query');
    const operation = query.match(/\{\s*(\w+)/)?.[1] ?? 'unknown';
    const retrySafe = isRead || RETRY_SAFE_MUTATIONS.has(operation);
    const attempts = retrySafe ? this.#retries + 1 : 1;

    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#send(query, variables, operation, retrySafe);
      } catch (error) {
        if (error instanceof InfraError && error.code === 'temporary' && attempt < attempts) {
          await this.#sleep(500 * 2 ** (attempt - 1));
          continue;
        }

        throw error;
      }
    }
  }

  async #send(
    query: string,
    variables: Record<string, unknown>,
    operation: string,
    retrySafe: boolean,
  ): Promise<Record<string, unknown>> {
    let response: Response;

    try {
      response = await this.#transport(RAILWAY_API, {
        method: 'POST',

        /*
         * Cloudflare Workers only accept 'follow' or 'manual' here ('error' throws before sending), so a redirect
         * comes back as a 3xx response and is refused below: tokens are never sent on to another host.
         */
        redirect: 'manual',
        signal: AbortSignal.timeout(this.#timeoutMs),
        headers: { Authorization: `Bearer ${this.#token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables }),
      });
    } catch {
      this.#logger.warn('Railway request did not complete', { operation });

      // A mutation that timed out may or may not have happened: never resend it here; the caller reconciles.
      throw new InfraError(retrySafe ? 'temporary' : 'provider', 'The hosting provider did not answer in time.', {
        retryable: true,
      });
    }

    refuseRedirect(response, 'The hosting provider');

    if (TEMPORARY_STATUSES.has(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      this.#logger.warn('Railway is temporarily unavailable', { operation, httpStatus: response.status });

      throw new InfraError(
        retrySafe ? 'temporary' : 'provider',
        'The hosting provider is busy right now. Devr will try again.',
        { retryable: true },
      );
    }

    let body: Record<string, unknown>;

    try {
      body = record(await readJson(response), operation);
    } catch {
      this.#logger.error('Railway sent an unreadable answer', { operation, httpStatus: response.status });
      throw new InfraError('provider', 'The hosting provider sent an unreadable answer.');
    }

    const errors = Array.isArray(body.errors) ? (body.errors as { extensions?: { code?: string } }[]) : [];
    const data = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : null;

    if (!response.ok || errors.length > 0 || !data) {
      const codes = errors.map((error) =>
        KNOWN_CODES.has(error?.extensions?.code ?? '') ? error.extensions!.code! : 'PROVIDER_ERROR',
      );

      // Never log provider messages, request variables, headers or credentials.
      this.#logger.error('Railway request rejected', { operation, httpStatus: response.status, codes });

      if (response.status === 401 || response.status === 403 || codes.includes('UNAUTHENTICATED')) {
        throw new InfraError('configuration', 'Railway did not accept the saved token. An admin can update it.');
      }

      if (codes.includes('FORBIDDEN')) {
        throw new InfraError('configuration', 'The Railway token is not allowed to do this in the chosen workspace.');
      }

      if (codes.includes('BAD_USER_INPUT')) {
        // A validation refusal: Railway created nothing, so the step can safely run again once the input is fixed.
        throw new InfraError('invalid', 'The hosting provider refused the request.');
      }

      if (codes.includes('NOT_FOUND')) {
        throw new InfraError('not_found', 'The hosting provider could not find this resource.');
      }

      throw new InfraError('provider', 'The hosting provider could not complete the request.');
    }

    return data;
  }

  /* ---------- projects ---------- */

  async createProject(name: string, marker: string): Promise<string> {
    const data = await this.#query('mutation($input:ProjectCreateInput!){projectCreate(input:$input){id}}', {
      input: {
        name,
        description: marker,
        workspaceId: this.#workspaceId,
        isPublic: false,
        defaultEnvironmentName: 'production',
      },
    });

    return str(record(data.projectCreate, 'projectCreate').id, 'projectCreate');
  }

  async inspectProject(id: string): Promise<RailwayProject> {
    const data = await this.#query(
      `query($id:String!){project(id:$id){id name description services{edges{node{id name}}} environments{edges{node{id name}}}}}`,
      { id },
    );

    const project = record(data.project, 'project');

    return {
      id: str(project.id, 'project'),
      name: optStr(project.name) ?? '',
      description: optStr(project.description),
      services: named(project.services, 'project services'),
      environments: named(project.environments, 'project environments'),
    };
  }

  /** The one project carrying this marker, or null. Two matches need a person to look. */
  async findProject(marker: string): Promise<string | null> {
    const data = await this.#query(
      'query($workspaceId:String!){projects(workspaceId:$workspaceId){edges{node{id description}}}}',
      { workspaceId: this.#workspaceId },
    );

    const matches = edges(data.projects, 'projects').filter((node) => node.description === marker);

    if (matches.length > 1) {
      throw new InfraError(
        'reconciliation_required',
        'More than one hosting project claims this app. An admin needs to remove the extra one.',
      );
    }

    return matches[0] ? str(matches[0].id, 'projects') : null;
  }

  /** Throws unless the project carries exactly this marker. */
  async assertOwned(projectId: string, marker: string): Promise<RailwayProject> {
    const project = await this.inspectProject(projectId);

    if (project.description !== marker) {
      throw new InfraError('ownership', 'This hosting project does not belong to this app, so Devr left it alone.');
    }

    return project;
  }

  /** Deletes the project only when its marker matches. */
  async deleteProject(projectId: string, marker: string): Promise<void> {
    await this.assertOwned(projectId, marker);

    const data = await this.#query('mutation($id:String!){projectDelete(id:$id)}', { id: projectId });
    confirmed(data.projectDelete, 'the deletion');
  }

  /* ---------- environments ---------- */

  async createEnvironment(projectId: string, name: string): Promise<string> {
    const data = await this.#query('mutation($input:EnvironmentCreateInput!){environmentCreate(input:$input){id}}', {
      input: { projectId, name, skipInitialDeploys: true },
    });

    return str(record(data.environmentCreate, 'environmentCreate').id, 'environmentCreate');
  }

  async findEnvironment(projectId: string, name: string): Promise<string | null> {
    const project = await this.inspectProject(projectId);

    return project.environments.find((environment) => environment.name === name)?.id ?? null;
  }

  /* ---------- services ---------- */

  /** A service built from a GitHub repo; the branch applies to the environment it is created in. */
  async createRepoService(projectId: string, name: string, repo: string, branch: string): Promise<string> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      throw new InfraError('invalid', 'The code repository name is not valid.');
    }

    let data: Record<string, unknown>;

    try {
      data = await this.#query('mutation($input:ServiceCreateInput!){serviceCreate(input:$input){id}}', {
        input: { projectId, name, source: { repo }, branch },
      });
    } catch (error) {
      if (error instanceof InfraError && error.code === 'invalid') {
        const owner = repo.split('/')[0];
        throw new InfraError(
          'configuration',
          `Railway can’t read the code repository ${repo}. Install Railway’s GitHub app on ${owner} with access to all repositories (github.com/apps/railway-app), then press Try again.`,
        );
      }

      throw error;
    }

    return str(record(data.serviceCreate, 'serviceCreate').id, 'serviceCreate');
  }

  /** A service from a container image (databases). */
  async createImageService(projectId: string, name: string, image: string): Promise<string> {
    const data = await this.#query('mutation($input:ServiceCreateInput!){serviceCreate(input:$input){id}}', {
      input: { projectId, name, source: { image } },
    });

    return str(record(data.serviceCreate, 'serviceCreate').id, 'serviceCreate');
  }

  async findService(projectId: string, name: string): Promise<string | null> {
    const project = await this.inspectProject(projectId);

    return project.services.find((service) => service.name === name)?.id ?? null;
  }

  /** Which branch deploys to this environment (dev → dev, main → production). Idempotent. */
  async connectBranch(scope: ResourceScope, repo: string, branch: string): Promise<void> {
    const data = await this.#query(
      'query($projectId:String!,$environmentId:String!,$serviceId:String!){deploymentTriggers(projectId:$projectId,environmentId:$environmentId,serviceId:$serviceId){edges{node{id branch}}}}',
      { ...scope },
    );
    const triggers = edges(data.deploymentTriggers, 'deploymentTriggers').map((node) => ({
      id: str(node.id, 'deploymentTriggers'),
      branch: optStr(node.branch),
    }));

    if (triggers.some((trigger) => trigger.branch === branch)) {
      return;
    }

    if (triggers[0]) {
      await this.#query(
        'mutation($id:String!,$input:DeploymentTriggerUpdateInput!){deploymentTriggerUpdate(id:$id,input:$input){id}}',
        { id: triggers[0].id, input: { branch } },
      );

      return;
    }

    await this.#query('mutation($input:DeploymentTriggerCreateInput!){deploymentTriggerCreate(input:$input){id}}', {
      input: {
        ...scope,
        provider: 'github',
        repository: repo,
        branch,
        checkSuites: false,
        rootDirectory: '',
      },
    });
  }

  /** Health check and restart policy for an app service in one environment. Idempotent. */
  async configureService(scope: ResourceScope, input: Record<string, unknown>): Promise<void> {
    const data = await this.#query(
      'mutation($serviceId:String!,$environmentId:String!,$input:ServiceInstanceUpdateInput!){serviceInstanceUpdate(serviceId:$serviceId,environmentId:$environmentId,input:$input)}',
      { serviceId: scope.serviceId, environmentId: scope.environmentId, input },
    );
    confirmed(data.serviceInstanceUpdate, 'the service settings');
  }

  /* ---------- volumes ---------- */

  async createVolume(scope: ResourceScope, mountPath: string): Promise<string> {
    const data = await this.#query('mutation($input:VolumeCreateInput!){volumeCreate(input:$input){id}}', {
      input: { ...scope, mountPath },
    });

    return str(record(data.volumeCreate, 'volumeCreate').id, 'volumeCreate');
  }

  async findVolume(scope: ResourceScope, mountPath: string): Promise<string | null> {
    const data = await this.#query(
      'query($id:String!){environment(id:$id){volumeInstances{edges{node{volumeId serviceId mountPath}}}}}',
      { id: scope.environmentId },
    );

    const environment = record(data.environment, 'environment');

    const matches = edges(environment.volumeInstances, 'volumeInstances').filter(
      (node) => node.serviceId === scope.serviceId && node.mountPath === mountPath,
    );

    if (matches.length > 1) {
      throw new InfraError(
        'reconciliation_required',
        'The database has more than one storage disk. An admin needs to look.',
      );
    }

    return matches[0] ? str(matches[0].volumeId, 'volumeInstances') : null;
  }

  /* ---------- variables ---------- */

  async getVariables(scope: ResourceScope): Promise<Record<string, string>> {
    const data = await this.#query(
      'query($projectId:String!,$environmentId:String!,$serviceId:String){variables(projectId:$projectId,environmentId:$environmentId,serviceId:$serviceId,unrendered:true)}',
      { ...scope },
    );

    const values = record(data.variables ?? {}, 'variables');

    return Object.fromEntries(
      Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  }

  /** Sets these variables (others are kept) without starting a deploy. Idempotent. */
  async upsertVariables(scope: ResourceScope, variables: Record<string, string>): Promise<void> {
    for (const name of Object.keys(variables)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) {
        throw new InfraError('invalid', `“${name.slice(0, 40)}” is not a valid setting name.`);
      }
    }

    const data = await this.#query(
      'mutation($input:VariableCollectionUpsertInput!){variableCollectionUpsert(input:$input)}',
      { input: { ...scope, variables, skipDeploys: true } },
    );
    confirmed(data.variableCollectionUpsert, 'the settings');
  }

  /* ---------- domains ---------- */

  /** The service's Railway address in this environment, created on first use. */
  async serviceDomain(scope: ResourceScope, targetPort: number): Promise<string> {
    const data = await this.#query(
      'query($projectId:String!,$environmentId:String!,$serviceId:String!){domains(projectId:$projectId,environmentId:$environmentId,serviceId:$serviceId){serviceDomains{domain}}}',
      { ...scope },
    );

    const existing = record(data.domains, 'domains').serviceDomains;

    let domain = Array.isArray(existing) ? optStr(record(existing[0] ?? {}, 'domains').domain) : null;

    if (!domain) {
      const created = await this.#query(
        'mutation($input:ServiceDomainCreateInput!){serviceDomainCreate(input:$input){domain}}',
        { input: { serviceId: scope.serviceId, environmentId: scope.environmentId, targetPort } },
      );
      domain = str(record(created.serviceDomainCreate, 'serviceDomainCreate').domain, 'serviceDomainCreate');
    }

    if (!/^[a-z0-9-]+\.up\.railway\.app$/.test(domain)) {
      throw new InfraError('provider', 'The hosting provider returned an unexpected address.');
    }

    return `https://${domain}`;
  }

  async createCustomDomain(scope: ResourceScope, domain: string, targetPort: number): Promise<CustomDomain> {
    const data = await this.#query(
      'mutation($input:CustomDomainCreateInput!){customDomainCreate(input:$input){id domain status{dnsRecords{recordType hostlabel requiredValue status}}}}',
      { input: { ...scope, domain, targetPort } },
    );

    return parseCustomDomain(data.customDomainCreate);
  }

  async customDomain(projectId: string, id: string): Promise<CustomDomain> {
    const data = await this.#query(
      'query($id:String!,$projectId:String!){customDomain(id:$id,projectId:$projectId){id domain status{dnsRecords{recordType hostlabel requiredValue status}}}}',
      { id, projectId },
    );

    return parseCustomDomain(data.customDomain);
  }

  async findCustomDomain(scope: ResourceScope, domain: string): Promise<CustomDomain | null> {
    const data = await this.#query(
      'query($projectId:String!,$environmentId:String!,$serviceId:String!){domains(projectId:$projectId,environmentId:$environmentId,serviceId:$serviceId){customDomains{id domain status{dnsRecords{recordType hostlabel requiredValue status}}}}}',
      { ...scope },
    );

    const list = record(data.domains, 'domains').customDomains;

    if (!Array.isArray(list)) {
      return null;
    }

    const match = list.find((item) => record(item, 'customDomains').domain === domain);

    return match ? parseCustomDomain(match) : null;
  }

  /* ---------- deployments ---------- */

  async deployments(scope: ResourceScope, limit = 10): Promise<Deployment[]> {
    const data = await this.#query(
      'query($first:Int!,$input:DeploymentListInput!){deployments(first:$first,input:$input){edges{node{id status createdAt meta}}}}',
      { first: Math.min(Math.max(limit, 1), 50), input: { ...scope } },
    );

    return edges(data.deployments, 'deployments').map(parseDeployment);
  }

  async latestDeployment(scope: ResourceScope): Promise<Deployment | null> {
    return (await this.deployments(scope, 1))[0] ?? null;
  }

  /** Starts a deployment of the service's current source. Returns the deployment id. */
  async deploy(scope: ResourceScope): Promise<string> {
    const data = await this.#query(
      'mutation($serviceId:String!,$environmentId:String!){serviceInstanceDeployV2(serviceId:$serviceId,environmentId:$environmentId)}',
      { serviceId: scope.serviceId, environmentId: scope.environmentId },
    );

    return str(data.serviceInstanceDeployV2, 'serviceInstanceDeployV2');
  }

  async redeploy(deploymentId: string): Promise<string> {
    const data = await this.#query('mutation($id:String!){deploymentRedeploy(id:$id){id}}', { id: deploymentId });

    return str(record(data.deploymentRedeploy, 'deploymentRedeploy').id, 'deploymentRedeploy');
  }

  async rollback(deploymentId: string): Promise<void> {
    const data = await this.#query('mutation($id:String!){deploymentRollback(id:$id)}', { id: deploymentId });
    confirmed(data.deploymentRollback, 'the rollback');
  }

  /** Stops a deployment (archiving an app stops its servers but keeps its data). */
  async stopDeployment(deploymentId: string): Promise<void> {
    const data = await this.#query('mutation($id:String!){deploymentRemove(id:$id)}', { id: deploymentId });
    confirmed(data.deploymentRemove, 'stopping the app');
  }

  /** The last lines of a deployment's build and runtime logs. */
  async logs(deploymentId: string, limit = 100): Promise<{ build: LogLine[]; runtime: LogLine[] }> {
    const data = await this.#query(
      'query($id:String!,$limit:Int!){buildLogs(deploymentId:$id,limit:$limit){message timestamp severity} deploymentLogs(deploymentId:$id,limit:$limit){message timestamp severity}}',
      { id: deploymentId, limit: Math.min(Math.max(limit, 1), 500) },
    );

    const lines = (value: unknown): LogLine[] =>
      Array.isArray(value)
        ? value.map((item) => {
            const line = record(item, 'logs');

            return {
              at: optStr(line.timestamp),
              message: (optStr(line.message) ?? '').slice(0, 2000),
              severity: optStr(line.severity),
            };
          })
        : [];

    return { build: lines(data.buildLogs), runtime: lines(data.deploymentLogs) };
  }
}

function parseDeployment(node: Record<string, unknown>): Deployment {
  const meta = node.meta && typeof node.meta === 'object' ? (node.meta as Record<string, unknown>) : {};

  return {
    id: str(node.id, 'deployment'),
    status: str(node.status, 'deployment'),
    createdAt: optStr(node.createdAt) ?? new Date(0).toISOString(),
    commitHash: optStr(meta.commitHash),
    commitMessage: optStr(meta.commitMessage)?.slice(0, 200) ?? null,
  };
}

function parseCustomDomain(value: unknown): CustomDomain {
  const domain = record(value, 'customDomain');
  const status = domain.status && typeof domain.status === 'object' ? (domain.status as Record<string, unknown>) : {};
  const records = Array.isArray(status.dnsRecords) ? status.dnsRecords : [];

  return {
    id: str(domain.id, 'customDomain'),
    domain: str(domain.domain, 'customDomain'),
    records: records.map((item) => {
      const entry = record(item, 'dnsRecords');

      return {
        type: (optStr(entry.recordType) ?? 'CNAME').replace(/^DNS_RECORD_TYPE_/, ''),
        host: optStr(entry.hostlabel) ?? '@',
        value: optStr(entry.requiredValue) ?? '',
        status: (optStr(entry.status) ?? 'PENDING').replace(/^DNS_RECORD_STATUS_/, ''),
      };
    }),
  };
}
