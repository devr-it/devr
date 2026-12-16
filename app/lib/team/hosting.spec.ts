import { describe, expect, it } from 'vitest';
import {
  checkStack,
  cleanOverride,
  CONNECTIONS,
  DEFAULT_STACK,
  describeDestination,
  detectAppFacts,
  githubDestination,
  hasBlockingIssue,
  PRESETS,
  presetFor,
  PROVIDERS,
  publishPlan,
  resolveStack,
  validateGithubConfig,
  workspaceStack,
  type GithubCodeConfig,
  type Stack,
} from './hosting';

const railwayStack: Stack = { code: 'github', compute: 'railway', database: 'railway-postgres', files: 'devr' };

describe('presets and defaults', () => {
  it('Simple is the first preset and the fallback stack: everything on Devr', () => {
    expect(PRESETS[0]).toMatchObject({ id: 'simple', stack: DEFAULT_STACK });

    // "Recommended" now belongs to Pick for me, not to a preset.
    expect(PRESETS.some((preset) => preset.recommended)).toBe(false);
    expect(DEFAULT_STACK).toEqual({ code: 'none', compute: 'devr', database: 'devr', files: 'devr' });
    expect(workspaceStack({})).toEqual({ stack: DEFAULT_STACK, source: 'default' });
  });

  it('offers a Railway preset with code on GitHub and its own Postgres', () => {
    expect(PRESETS.find((preset) => preset.id === 'railway')?.stack).toEqual(railwayStack);
    expect(presetFor(railwayStack)?.id).toBe('railway');
    expect(presetFor({ ...DEFAULT_STACK, files: 's3' })).toBeNull();
  });

  it('every preset is a valid combination', () => {
    for (const preset of PRESETS) {
      expect(hasBlockingIssue(checkStack(preset.stack)), preset.id).toBe(false);
    }
  });

  it('keeps Railway for workspaces that had it connected before stacks existed', () => {
    expect(workspaceStack({ legacyRailway: true })).toEqual({ stack: railwayStack, source: 'legacy' });
  });

  it('a saved default wins over the legacy guess; the server setting wins over both', () => {
    expect(workspaceStack({ workspaceStack: DEFAULT_STACK, legacyRailway: true }).source).toBe('workspace');
    expect(workspaceStack({ workspaceStack: DEFAULT_STACK, environmentPreset: 'railway' })).toEqual({
      stack: railwayStack,
      source: 'environment',
    });
    expect(workspaceStack({ environmentPreset: 'nonsense' }).source).toBe('default');
  });

  it('marks everything beyond Stage 1 as coming soon', () => {
    const working = PROVIDERS.filter((item) => !item.comingSoon).map((item) => `${item.slot}:${item.id}`);
    expect(working.sort()).toEqual(
      [
        'code:github',
        'code:none',
        'compute:railway',
        'compute:devr',
        'database:railway-postgres',
        'database:railway-mysql',
        'database:railway-mongo',
        'database:devr',
        'files:devr',
      ].sort(),
    );
    expect(CONNECTIONS.filter((item) => !item.comingSoon).map((item) => item.id)).toEqual(['github', 'railway']);

    // Coming soon: no guide yet, except the fields Dokploy and Coolify will ask for (server address and API token).
    const planned = CONNECTIONS.filter((item) => item.comingSoon && item.steps.length > 0).map((item) => item.id);
    expect(planned).toEqual(['dokploy', 'coolify']);
    expect(CONNECTIONS.find((item) => item.id === 'dokploy')?.keys).toEqual(['DOKPLOY_URL', 'DOKPLOY_API_TOKEN']);
    expect(CONNECTIONS.find((item) => item.id === 'coolify')?.keys).toEqual(['COOLIFY_URL', 'COOLIFY_API_TOKEN']);
  });
});

describe('per-app overrides', () => {
  it('drops unknown slots and values', () => {
    expect(cleanOverride({ code: 'github', compute: 'mainframe', other: 'x' })).toEqual({ code: 'github' });
    expect(cleanOverride(null)).toEqual({});
  });

  it('applies the app’s own choices on top of the workspace default, slot by slot', () => {
    const resolved = resolveStack({ workspaceStack: DEFAULT_STACK, projectOverride: { code: 'github' } });
    expect(resolved.stack).toEqual({ ...DEFAULT_STACK, code: 'github' });
    expect(resolved.overridden).toEqual(['code']);
    expect(resolved.workspace).toEqual(DEFAULT_STACK);
  });

  it('keeps an app that already has Railway hosting on Railway when the workspace default changes', () => {
    expect(resolveStack({ workspaceStack: DEFAULT_STACK, hasOwnHosting: true }).stack).toEqual(railwayStack);
  });

  it('an explicit app choice still wins over existing hosting', () => {
    expect(
      resolveStack({ workspaceStack: DEFAULT_STACK, hasOwnHosting: true, projectOverride: { compute: 'devr' } }).stack
        .compute,
    ).toBe('devr');
  });
});

describe('compatibility', () => {
  it('GitHub code with the Devr host is fine', () => {
    expect(checkStack({ ...DEFAULT_STACK, code: 'github' })).toEqual([]);
  });

  it('Railway needs the code on GitHub and its own database', () => {
    const issues = checkStack({ ...railwayStack, code: 'none', database: 'devr' });
    expect(issues.filter((issue) => issue.level === 'error').map((issue) => issue.slot)).toEqual(['code', 'database']);
  });

  it('Railway Postgres only works with apps on Railway', () => {
    const issues = checkStack({ ...DEFAULT_STACK, database: 'railway-postgres' });
    expect(hasBlockingIssue(issues)).toBe(true);
    expect(issues.some((issue) => issue.message.includes('only reachable from apps that run on Railway'))).toBe(true);
  });

  it('apps with their own server (FastAPI, Node) need container compute', () => {
    const python = checkStack(DEFAULT_STACK, { builtinBackend: false, server: 'python', pglite: false });
    expect(python[0]).toMatchObject({ slot: 'compute', level: 'error' });
    expect(python[0].message).toContain('Python');
    expect(hasBlockingIssue(checkStack(railwayStack, { builtinBackend: false, server: 'python', pglite: false }))).toBe(
      false,
    );
  });

  it('warns that PGlite is preview-only', () => {
    const issues = checkStack(DEFAULT_STACK, { builtinBackend: false, server: 'none', pglite: true });
    expect(issues).toEqual([expect.objectContaining({ slot: 'database', level: 'warning' })]);
  });

  it('warns that the built-in backend only runs on the Devr host', () => {
    const issues = checkStack(railwayStack, { builtinBackend: true, server: 'none', pglite: false });
    expect(issues.some((issue) => issue.level === 'warning' && issue.slot === 'compute')).toBe(true);
  });

  it('coming-soon providers block publishing with a plain reason', () => {
    const issues = checkStack({ ...DEFAULT_STACK, files: 's3' });
    expect(issues).toEqual([{ slot: 'files', level: 'error', message: expect.stringContaining('coming soon') }]);
  });

  it('reads what kind of app it is from its files', () => {
    expect(
      detectAppFacts({
        '/home/project/package.json': '{"dependencies":{"hono":"^4","@electric-sql/pglite":"^0.2"}}',
        '/home/project/studio.backend.json': '{}',
      }),
    ).toEqual({ builtinBackend: true, server: 'node', pglite: true });
    expect(detectAppFacts({ 'requirements.txt': 'fastapi==0.110\nuvicorn' }).server).toBe('python');
    expect(detectAppFacts({ 'package.json': '{"dependencies":{"react":"^19"}}' })).toEqual({
      builtinBackend: false,
      server: 'none',
      pglite: false,
    });
  });
});

describe('publish routing', () => {
  it('Devr host: the browser uploads to the app host, nothing else', () => {
    expect(publishPlan(DEFAULT_STACK)).toEqual({ compute: 'app-host', code: null });
  });

  it('Devr host with code on GitHub: app host plus a code export job', () => {
    expect(publishPlan({ ...DEFAULT_STACK, code: 'github' })).toEqual({ compute: 'app-host', code: 'github-job' });
  });

  it('Railway: the Railway job, which keeps the code in its own repository', () => {
    expect(publishPlan(railwayStack)).toEqual({ compute: 'railway-job', code: null });
  });
});

describe('GitHub code settings', () => {
  const valid = { ownerKind: 'org', owner: 'acme', layout: 'repo-per-app', repoPattern: 'app-{app}', branch: 'main' };

  it('accepts an organization with a repository per app', () => {
    const result = validateGithubConfig(valid);
    expect(result.ok).toBe(true);
  });

  it('needs an organization name for organizations, not for the token’s account', () => {
    expect(validateGithubConfig({ ...valid, owner: '' })).toMatchObject({
      ok: false,
      errors: { owner: expect.any(String) },
    });
    expect(validateGithubConfig({ ...valid, ownerKind: 'user', owner: '' }).ok).toBe(true);
    expect(validateGithubConfig({ ...valid, owner: 'bad name!' }).ok).toBe(false);
  });

  it('needs {app} in the repository pattern so apps never share a repository by accident', () => {
    expect(validateGithubConfig({ ...valid, repoPattern: 'apps' })).toMatchObject({
      ok: false,
      errors: { repoPattern: expect.stringContaining('{app}') },
    });
  });

  it('one shared repository needs its name and a folder per app', () => {
    const base = { ...valid, layout: 'one-repo' };
    expect(validateGithubConfig({ ...base, repo: '' })).toMatchObject({
      ok: false,
      errors: { repo: expect.any(String) },
    });
    expect(validateGithubConfig({ ...base, repo: 'apps', folderPattern: 'apps' }).ok).toBe(false);
    expect(validateGithubConfig({ ...base, repo: 'apps', folderPattern: '../{app}' }).ok).toBe(false);
    expect(validateGithubConfig({ ...base, repo: 'apps', folderPattern: '/apps/{app}/' })).toMatchObject({
      ok: true,
      config: { folderPattern: 'apps/{app}' },
    });
  });

  it('rejects unsafe branch names', () => {
    for (const branch of ['../main', 'a..b', '-x', 'feature/', 'x.lock', 'has space']) {
      expect(validateGithubConfig({ ...valid, branch }).ok, branch).toBe(false);
    }

    expect(validateGithubConfig({ ...valid, branch: 'release/devr' }).ok).toBe(true);
  });

  it('works out where each app’s code goes', () => {
    const perApp = (validateGithubConfig(valid) as { config: GithubCodeConfig }).config;
    expect(githubDestination(perApp, 'expense-tracker')).toEqual({
      ownerKind: 'org',
      owner: 'acme',
      repo: 'app-expense-tracker',
      path: '',
      branch: 'main',
      createRepo: true,
    });

    const shared = (
      validateGithubConfig({
        ...valid,
        layout: 'one-repo',
        repo: 'tools',
        folderPattern: 'apps/{app}',
        branch: 'dev',
      }) as {
        config: GithubCodeConfig;
      }
    ).config;

    const destination = githubDestination(shared, 'expense-tracker');
    expect(destination).toMatchObject({
      repo: 'tools',
      path: 'apps/expense-tracker',
      branch: 'dev',
      createRepo: false,
    });
    expect(describeDestination(destination)).toBe('acme/tools/apps/expense-tracker');
  });
});
