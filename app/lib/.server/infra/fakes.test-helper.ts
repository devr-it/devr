import type { HttpTransport } from './http.ts';

/*
 * In-memory stand-ins for the Railway GraphQL API and the GitHub REST API, so
 * tests exercise the real clients without any network. Each keeps just enough
 * state to answer the calls Devr makes, and records every call.
 */

type Json = Record<string, unknown>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export interface FakeRailwayState {
  projects: { id: string; name: string; description: string; workspaceId: string }[];
  environments: { id: string; projectId: string; name: string }[];
  services: { id: string; projectId: string; name: string; source: Json; branch?: string }[];
  volumes: { id: string; serviceId: string; environmentId: string; mountPath: string }[];
  variables: Map<string, Record<string, string>>;
  domains: Map<string, string>;
  customDomains: { id: string; projectId: string; serviceId: string; environmentId: string; domain: string }[];
  triggers: { id: string; serviceId: string; environmentId: string; branch: string }[];
  deployments: {
    id: string;
    serviceId: string;
    environmentId: string;
    status: string;
    createdAt: string;
    commitHash?: string;
  }[];
  calls: { operation: string; variables: Json }[];
  deleted: string[];
}

export interface FakeRailway {
  state: FakeRailwayState;
  transport: HttpTransport;

  /** Make the next call to this operation fail (`timeout` = the request never answers, after the effect). */
  failNext(operation: string, mode: 'timeout' | 'timeout-before' | 'error' | 'unavailable' | 'refused'): void;
}

export function fakeRailway(): FakeRailway {
  let counter = 0;

  const id = (prefix: string) => `${prefix}-${++counter}`;
  const failures = new Map<string, 'timeout' | 'timeout-before' | 'error' | 'unavailable' | 'refused'>();

  const state: FakeRailwayState = {
    projects: [],
    environments: [],
    services: [],
    volumes: [],
    variables: new Map(),
    domains: new Map(),
    customDomains: [],
    triggers: [],
    deployments: [],
    calls: [],
    deleted: [],
  };

  const varKey = (v: Json) => `${v.environmentId}:${v.serviceId}`;

  const deploy = (serviceId: string, environmentId: string) => {
    const deployment = {
      id: id('dep'),
      serviceId,
      environmentId,
      status: 'SUCCESS',
      createdAt: new Date(Date.now() + counter).toISOString(),
      commitHash: 'a'.repeat(40),
    };
    state.deployments.unshift(deployment);

    return deployment.id;
  };

  function handle(operation: string, v: Json): unknown {
    const input = (v.input ?? {}) as Json;

    switch (operation) {
      case 'projectCreate': {
        const project = {
          id: id('proj'),
          name: String(input.name),
          description: String(input.description),
          workspaceId: String(input.workspaceId),
        };
        state.projects.push(project);
        state.environments.push({ id: id('env'), projectId: project.id, name: String(input.defaultEnvironmentName) });

        return { projectCreate: { id: project.id } };
      }
      case 'project': {
        const project = state.projects.find((item) => item.id === v.id);

        if (!project) {
          return null;
        }

        return {
          project: {
            ...project,
            services: { edges: state.services.filter((s) => s.projectId === project.id).map((node) => ({ node })) },
            environments: {
              edges: state.environments.filter((e) => e.projectId === project.id).map((node) => ({ node })),
            },
          },
        };
      }
      case 'projects':
        return {
          projects: {
            edges: state.projects
              .filter((p) => p.workspaceId === v.workspaceId)
              .map((p) => ({ node: { id: p.id, description: p.description } })),
          },
        };
      case 'projectDelete':
        state.projects = state.projects.filter((p) => p.id !== v.id);
        state.deleted.push(String(v.id));

        return { projectDelete: true };
      case 'environmentCreate': {
        const environment = { id: id('env'), projectId: String(input.projectId), name: String(input.name) };
        state.environments.push(environment);

        return { environmentCreate: { id: environment.id } };
      }
      case 'serviceCreate': {
        const service = {
          id: id('svc'),
          projectId: String(input.projectId),
          name: String(input.name),
          source: input.source as Json,
          branch: input.branch as string | undefined,
        };
        state.services.push(service);

        return { serviceCreate: { id: service.id } };
      }
      case 'deploymentTriggers':
        return {
          deploymentTriggers: {
            edges: state.triggers
              .filter((t) => t.serviceId === v.serviceId && t.environmentId === v.environmentId)
              .map((node) => ({ node })),
          },
        };
      case 'deploymentTriggerCreate': {
        const trigger = {
          id: id('trg'),
          serviceId: String(input.serviceId),
          environmentId: String(input.environmentId),
          branch: String(input.branch),
        };
        state.triggers.push(trigger);

        return { deploymentTriggerCreate: { id: trigger.id } };
      }
      case 'deploymentTriggerUpdate': {
        const trigger = state.triggers.find((t) => t.id === v.id);

        if (trigger) {
          trigger.branch = String(input.branch);
        }

        return { deploymentTriggerUpdate: { id: v.id } };
      }
      case 'serviceInstanceUpdate':
        return { serviceInstanceUpdate: true };
      case 'volumeCreate': {
        const volume = {
          id: id('vol'),
          serviceId: String(input.serviceId),
          environmentId: String(input.environmentId),
          mountPath: String(input.mountPath),
        };
        state.volumes.push(volume);

        return { volumeCreate: { id: volume.id } };
      }
      case 'environment':
        return {
          environment: {
            volumeInstances: {
              edges: state.volumes
                .filter((vol) => vol.environmentId === v.id)
                .map((vol) => ({ node: { volumeId: vol.id, serviceId: vol.serviceId, mountPath: vol.mountPath } })),
            },
          },
        };
      case 'variables':
        return { variables: state.variables.get(varKey(v)) ?? {} };
      case 'variableCollectionUpsert':
        state.variables.set(varKey(input), {
          ...(state.variables.get(varKey(input)) ?? {}),
          ...(input.variables as Record<string, string>),
        });

        return { variableCollectionUpsert: true };
      case 'domains': {
        const domain = state.domains.get(varKey(v));
        return {
          domains: {
            serviceDomains: domain ? [{ domain }] : [],
            customDomains: state.customDomains
              .filter((d) => d.serviceId === v.serviceId && d.environmentId === v.environmentId)
              .map((d) => ({ id: d.id, domain: d.domain, status: { dnsRecords: [] } })),
          },
        };
      }
      case 'serviceDomainCreate': {
        const domain = `app-${++counter}.up.railway.app`;
        state.domains.set(varKey(input), domain);

        return { serviceDomainCreate: { domain } };
      }
      case 'customDomainCreate': {
        const entry = {
          id: id('cd'),
          projectId: String(input.projectId),
          serviceId: String(input.serviceId),
          environmentId: String(input.environmentId),
          domain: String(input.domain),
        };
        state.customDomains.push(entry);

        return { customDomainCreate: customDomainBody(entry) };
      }
      case 'customDomain': {
        const entry = state.customDomains.find((d) => d.id === v.id);
        return { customDomain: entry ? customDomainBody(entry) : null };
      }
      case 'deployments':
        return {
          deployments: {
            edges: state.deployments
              .filter((d) => {
                const scope = v.input as Json;
                return d.serviceId === scope.serviceId && d.environmentId === scope.environmentId;
              })
              .slice(0, Number(v.first))
              .map((d) => ({
                node: { id: d.id, status: d.status, createdAt: d.createdAt, meta: { commitHash: d.commitHash } },
              })),
          },
        };
      case 'serviceInstanceDeployV2':
        return { serviceInstanceDeployV2: deploy(String(v.serviceId), String(v.environmentId)) };
      case 'deploymentRedeploy': {
        const previous = state.deployments.find((d) => d.id === v.id);
        return { deploymentRedeploy: { id: deploy(previous!.serviceId, previous!.environmentId) } };
      }
      case 'deploymentRollback':
        return { deploymentRollback: true };
      case 'deploymentRemove': {
        const deployment = state.deployments.find((d) => d.id === v.id);

        if (deployment) {
          deployment.status = 'REMOVED';
        }

        return { deploymentRemove: true };
      }
      default:
        throw new Error(`Fake Railway does not know ${operation}`);
    }
  }

  const transport: HttpTransport = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Json };
    const operation = body.query.match(/\{\s*(\w+)/)?.[1] ?? 'unknown';
    state.calls.push({ operation, variables: body.variables });

    // 'serviceCreate:repo' fails only the service built from a code repository.
    const fromRepo =
      operation === 'serviceCreate' &&
      Boolean((body.variables?.input as { source?: { repo?: string } } | undefined)?.source?.repo);

    const key = fromRepo && failures.has('serviceCreate:repo') ? 'serviceCreate:repo' : operation;
    const failure = failures.get(key);
    failures.delete(key);

    if (failure === 'refused') {
      return json({ errors: [{ message: 'Repo not accessible', extensions: { code: 'BAD_USER_INPUT' } }] });
    }

    if (failure === 'timeout-before') {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    }

    if (failure === 'unavailable') {
      return json({ errors: [{ message: 'upstream secret detail' }] }, 503);
    }

    if (failure === 'error') {
      return json({ errors: [{ message: 'internal: token abc leaked', extensions: { code: 'INTERNAL' } }] });
    }

    const data = handle(operation, body.variables);

    if (failure === 'timeout') {
      // The effect happened, but the answer never arrived.
      throw new DOMException('The operation timed out.', 'TimeoutError');
    }

    return data === null ? json({ errors: [{ extensions: { code: 'NOT_FOUND' } }] }) : json({ data });
  };

  return { state, transport, failNext: (operation, mode) => failures.set(operation, mode) };
}

function customDomainBody(entry: { id: string; domain: string }) {
  return {
    id: entry.id,
    domain: entry.domain,
    status: {
      dnsRecords: [
        {
          recordType: 'DNS_RECORD_TYPE_CNAME',
          hostlabel: 'app',
          requiredValue: 'xyz.up.railway.app',
          status: 'DNS_RECORD_STATUS_REQUIRES_UPDATE',
        },
      ],
    },
  };
}

/* ---------- GitHub ---------- */

export interface FakeGitHubState {
  repos: Map<string, { owner: string; name: string; description: string; archived: boolean; private: boolean }>;
  refs: Map<string, string>;
  commits: Map<string, { tree: string; parents: string[]; message: string }>;
  trees: Map<string, string>;
  calls: { method: string; path: string; body: Json | null; auth: string | null }[];
}

export interface FakeGitHubOptions {
  /** The token's account (GET /user). */
  login?: string;

  /** Classic token scopes (x-oauth-scopes); null for a fine-grained token. */
  scopes?: string[] | null;

  /** Organizations the token can see. */
  orgs?: string[];

  /** Answer 401 to everything (a wrong token). */
  rejectToken?: boolean;
}

export function fakeGitHub(options: FakeGitHubOptions = {}) {
  let counter = 0;

  const sha = () => (++counter).toString(16).padStart(40, '0');
  const state: FakeGitHubState = { repos: new Map(), refs: new Map(), commits: new Map(), trees: new Map(), calls: [] };
  const failures = new Map<string, number>();
  const blobs = new Map<string, string>();

  const pushDenied = new Set<string>();

  const createRepo = (owner: string, name: string, description: string) => {
    state.repos.set(`${owner}/${name}`, { owner, name, description, archived: false, private: true });

    const tree = sha();
    state.trees.set(tree, JSON.stringify([{ path: 'README.md', content: '# readme' }]));

    const commit = sha();
    state.commits.set(commit, { tree, parents: [], message: 'Initial commit' });
    state.refs.set(`${owner}/${name}:main`, commit);
  };

  const repoBody = (key: string) => {
    const repo = state.repos.get(key)!;
    return {
      name: repo.name,
      owner: { login: repo.owner },
      html_url: `https://github.com/${key}`,
      default_branch: 'main',
      description: repo.description,
      archived: repo.archived,
      permissions: { pull: true, push: !pushDenied.has(key), admin: false },
    };
  };

  const transport: HttpTransport = async (url, init) => {
    const method = init?.method ?? 'GET';
    const path = new URL(url).pathname;
    const body = init?.body ? (JSON.parse(String(init.body)) as Json) : null;
    const auth = new Headers(init?.headers).get('Authorization');
    state.calls.push({ method, path, body, auth });

    const failKey = `${method} ${path}`;

    if (failures.has(failKey)) {
      failures.delete(failKey);
      return json({ message: 'Server Error with secret' }, 502);
    }

    if (options.rejectToken) {
      return json({ message: 'Bad credentials' }, 401);
    }

    let match: RegExpMatchArray | null;

    if (method === 'GET' && path === '/user') {
      const scopes = options.scopes === undefined ? ['repo'] : options.scopes;

      return new Response(JSON.stringify({ login: options.login ?? 'octo' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...(scopes ? { 'x-oauth-scopes': scopes.join(', ') } : {}) },
      });
    }

    if (method === 'GET' && (match = path.match(/^\/orgs\/([^/]+)$/))) {
      return (options.orgs ?? []).includes(match[1]) ? json({ login: match[1] }) : json({ message: 'Not Found' }, 404);
    }

    if (method === 'POST' && path === '/user/repos') {
      const owner = options.login ?? 'octo';
      const key = `${owner}/${body!.name}`;

      if (state.repos.has(key)) {
        return json({ message: 'name already exists on this account' }, 422);
      }

      createRepo(owner, String(body!.name), String(body!.description));

      return json(repoBody(key), 201);
    }

    if (method === 'POST' && (match = path.match(/^\/orgs\/([^/]+)\/repos$/))) {
      const key = `${match[1]}/${body!.name}`;

      if (state.repos.has(key)) {
        return json({ message: 'name already exists on this account' }, 422);
      }

      createRepo(match[1], String(body!.name), String(body!.description));

      return json(repoBody(key), 201);
    }

    if ((match = path.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/))) {
      const key = `${match[1]}/${match[2]}`;
      const rest = match[3] ?? '';

      if (!state.repos.has(key)) {
        return json({ message: 'Not Found' }, 404);
      }

      if (rest === '' && method === 'GET') {
        return json(repoBody(key));
      }

      if (rest === '/transfer' && method === 'POST') {
        const to = String(body!.new_owner);
        const repo = state.repos.get(key)!;
        const next = `${to}/${match[2]}`;
        state.repos.delete(key);
        state.repos.set(next, { ...repo, owner: to });

        for (const [ref, head] of [...state.refs]) {
          if (ref.startsWith(`${key}:`)) {
            state.refs.delete(ref);
            state.refs.set(`${next}:${ref.slice(key.length + 1)}`, head);
          }
        }

        return json(repoBody(next), 202);
      }

      if (rest === '' && method === 'PATCH') {
        state.repos.get(key)!.archived = body!.archived === true;
        return json(repoBody(key));
      }

      let sub: RegExpMatchArray | null;

      if (method === 'GET' && (sub = rest.match(/^\/git\/ref\/heads\/(.+)$/))) {
        const head = state.refs.get(`${key}:${decodeURIComponent(sub[1])}`);
        return head ? json({ object: { sha: head } }) : json({ message: 'Not Found' }, 404);
      }

      if (method === 'POST' && rest === '/git/refs') {
        const branch = String(body!.ref).replace('refs/heads/', '');

        if (state.refs.has(`${key}:${branch}`)) {
          return json({ message: 'Reference already exists' }, 422);
        }

        state.refs.set(`${key}:${branch}`, String(body!.sha));

        return json({ ref: body!.ref }, 201);
      }

      if (method === 'PATCH' && (sub = rest.match(/^\/git\/refs\/heads\/(.+)$/))) {
        state.refs.set(`${key}:${decodeURIComponent(sub[1])}`, String(body!.sha));
        return json({ object: { sha: body!.sha } });
      }

      if (method === 'POST' && rest === '/git/blobs') {
        // Content-addressed, like git.
        const content = String(body!.content);
        const known = blobs.get(content) ?? sha();
        blobs.set(content, known);

        return json({ sha: known }, 201);
      }

      if (method === 'GET' && (sub = rest.match(/^\/git\/trees\/([0-9a-f]{40})$/))) {
        const entries = JSON.parse(state.trees.get(sub[1]) ?? '[]') as { path: string }[];
        return json({ sha: sub[1], tree: entries.map((entry) => ({ path: entry.path, type: 'blob' })) });
      }

      if (method === 'POST' && rest === '/git/trees' && body!.base_tree) {
        // A tree on top of another: entries replace by path, sha: null removes.
        const baseEntries = JSON.parse(state.trees.get(String(body!.base_tree)) ?? '[]') as Json[];
        const merged = new Map<string, Json>(baseEntries.map((entry) => [String(entry.path), entry]));

        for (const entry of body!.tree as Json[]) {
          if (entry.sha === null) {
            merged.delete(String(entry.path));
          } else {
            merged.set(String(entry.path), entry);
          }
        }

        const content = JSON.stringify(
          [...merged.values()].sort((a, b) => String(a.path).localeCompare(String(b.path))),
        );

        const existing = [...state.trees.entries()].find(([, value]) => value === content);

        if (existing) {
          return json({ sha: existing[0] }, 201);
        }

        const tree = sha();
        state.trees.set(tree, content);

        return json({ sha: tree }, 201);
      }

      if (method === 'POST' && rest === '/git/trees') {
        // Same content → same tree sha, like git.
        const content = JSON.stringify(body!.tree);
        const existing = [...state.trees.entries()].find(([, value]) => value === content);

        if (existing) {
          return json({ sha: existing[0] }, 201);
        }

        const tree = sha();
        state.trees.set(tree, content);

        return json({ sha: tree }, 201);
      }

      if (method === 'GET' && (sub = rest.match(/^\/git\/commits\/([0-9a-f]{40})$/))) {
        const commit = state.commits.get(sub[1]);
        return commit ? json({ sha: sub[1], tree: { sha: commit.tree } }) : json({ message: 'Not Found' }, 404);
      }

      if (method === 'POST' && rest === '/git/commits') {
        const commit = sha();
        state.commits.set(commit, {
          tree: String(body!.tree),
          parents: body!.parents as string[],
          message: String(body!.message),
        });

        return json({ sha: commit }, 201);
      }
    }

    return json({ message: `Fake GitHub does not know ${method} ${path}` }, 501);
  };

  return {
    state,
    transport,
    createRepo,

    /** The token may read this repository but not write to it. */
    denyPush: (repo: string) => pushDenied.add(repo),

    /** The next request to `METHOD /path` answers 502. */
    failNext: (method: string, path: string) => failures.set(`${method} ${path}`, 1),
    filesAt(repo: string, branch: string): { path: string; content?: string }[] {
      const head = state.refs.get(`${repo}:${branch}`);
      const tree = head ? state.commits.get(head)?.tree : undefined;

      return tree ? (JSON.parse(state.trees.get(tree) ?? '[]') as { path: string; content?: string }[]) : [];
    },
  };
}
