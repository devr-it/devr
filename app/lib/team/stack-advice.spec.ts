import { describe, expect, it } from 'vitest';
import { briefFactsFromMarkdown, briefMarkdown, briefSchema, DEFAULT_NEEDS } from './brief';
import {
  checkStack,
  COMPUTE_PROVIDERS,
  DATABASE_PROVIDERS,
  effectiveChoice,
  FILES_PROVIDERS,
  hasBlockingIssue,
  PROVIDERS,
  publishPanelState,
  SLOT_PROVIDERS,
  workspaceChoice,
  type ConnectionId,
  type Slot,
  type Stack,
} from './hosting';
import {
  compatibilityProblems,
  deriveAppNeeds,
  needsReason,
  recommendStack,
  STATIC_NEEDS,
  type AppNeeds,
} from './stack-advice';
import { COMPUTE_CATALOGUE, DATABASE_CATALOGUE, FILES_CATALOGUE } from './stack-catalogue';

/* Every provider counted as working: how Pick for me behaves once Stage 2 providers ship. */
const ALL_WORKING = SLOT_PROVIDERS as { [K in Slot]: readonly string[] };

const nodeApp: AppNeeds = { ...STATIC_NEEDS, server: 'node', database: 'relational', engine: 'postgres', signIn: true };
const fastApi: AppNeeds = { ...nodeApp, server: 'python' };

const builtinApp: AppNeeds = {
  ...STATIC_NEEDS,
  builtinBackend: true,
  database: 'relational',
  engine: 'builtin',
  signIn: true,
};

const frontEndWithAuth: AppNeeds = { ...STATIC_NEEDS, database: 'relational', engine: 'postgres', signIn: true };

const connected = (...ids: ConnectionId[]) => ({ connected: ids, githubCodeReady: ids.includes('github') });

const simple: Stack = { code: 'none', compute: 'devr', database: 'devr', files: 'devr' };

describe('the capability catalogue', () => {
  it('has exactly one entry for every compute, database and files provider', () => {
    expect(COMPUTE_CATALOGUE.map((item) => item.id).sort()).toEqual([...COMPUTE_PROVIDERS].sort());
    expect(DATABASE_CATALOGUE.map((item) => item.id).sort()).toEqual([...DATABASE_PROVIDERS].sort());
    expect(FILES_CATALOGUE.map((item) => item.id).sort()).toEqual([...FILES_PROVIDERS].sort());
  });

  it('lists Dokploy, Coolify, Render, Fly.io, Neon and Supabase as coming soon, doing nothing yet', () => {
    for (const id of ['dokploy', 'coolify', 'render', 'fly']) {
      expect(PROVIDERS.find((item) => item.slot === 'compute' && item.id === id)?.comingSoon, id).toBe(true);
    }

    for (const id of ['neon', 'supabase', 'dokploy-database', 'coolify-database', 'render-postgres', 'fly-postgres']) {
      expect(PROVIDERS.find((item) => item.slot === 'database' && item.id === id)?.comingSoon, id).toBe(true);
    }
  });

  it('never lets Vercel or Netlify run a long-running server, websockets or FastAPI', () => {
    for (const id of ['vercel', 'netlify']) {
      const entry = COMPUTE_CATALOGUE.find((item) => item.id === id)!;
      expect(entry.runs).toMatchObject({ nodeServer: false, pythonServer: false, websockets: false });
    }
  });
});

describe('Pick for me: the requested cases', () => {
  it('connected AWS, Railway and Supabase + a Node server app → Railway with Railway Postgres (one bill)', () => {
    const advice = recommendStack(nodeApp, connected('aws', 'railway', 'supabase', 'github'), { working: ALL_WORKING });

    expect(advice.stack).toMatchObject({ compute: 'railway', database: 'railway-postgres', code: 'github' });
    expect(advice.ready).toBe(true);
    expect(advice.headline).toBe('Railway (app + database)');
    expect(advice.reason).toBe('your app has its own server');
    expect(advice.reasons.join(' ')).toContain('one bill');
  });

  it('the same with today’s providers: Railway with Railway Postgres', () => {
    const advice = recommendStack(nodeApp, connected('aws', 'railway', 'supabase', 'github'));
    expect(advice.stack).toEqual({
      code: 'github',
      compute: 'railway',
      database: 'railway-postgres',
      files: 'devr',
    });
    expect(advice.ready).toBe(true);
  });

  it('connected Vercel and Supabase + a front end with sign-in → Vercel + Supabase', () => {
    const advice = recommendStack(frontEndWithAuth, connected('vercel', 'supabase'), { working: ALL_WORKING });

    expect(advice.stack).toMatchObject({ compute: 'vercel', database: 'supabase' });
    expect(advice.headline).toBe('Vercel + Supabase');
    expect(advice.ready).toBe(true);
    expect(advice.reasons.join(' ')).toContain('Supabase gives the Vercel front end its database, sign-in');
  });

  it('a FastAPI app with only Vercel connected → Devr and Vercel can’t host it; connect Railway', () => {
    const advice = recommendStack(fastApi, connected('vercel'));

    expect(advice.stack.compute).toBe('railway');
    expect(advice.ready).toBe(false);
    expect(advice.needsSetup).toEqual(['railway', 'github']);
    expect(advice.reason).toBe('your app has its own Python server');

    const said = advice.reasons.join(' ');
    expect(said).toContain('Devr app host only runs web apps that use Devr’s built-in backend');
    expect(said).toContain('Vercel only runs front ends and short serverless functions, not a Python (FastAPI) server');
    expect(said).toContain('Connect Railway and GitHub to publish it on Railway.');
  });

  it('nothing connected → Simple', () => {
    for (const needs of [STATIC_NEEDS, builtinApp, { ...builtinApp, uploads: true, audience: 'public' as const }]) {
      const advice = recommendStack(needs, connected());
      expect(advice.stack).toEqual(simple);
      expect(advice.ready).toBe(true);
      expect(advice.headline).toBe('Devr app host');
    }
  });
});

describe('Pick for me: more combinations', () => {
  it('apps on the built-in backend stay on the Devr app host whatever is connected', () => {
    const advice = recommendStack(builtinApp, connected('railway', 'github', 'vercel', 'supabase'), {
      working: ALL_WORKING,
    });

    expect(advice.stack).toMatchObject({
      compute: 'devr',
      database: 'devr',
      files: 'devr',
      code: 'github',
    });
    expect(advice.reason).toBe('your app uses Devr’s built-in sign-in and data');
  });

  it('keeps the code on GitHub when GitHub is ready, and not otherwise', () => {
    expect(recommendStack(STATIC_NEEDS, connected('github')).stack.code).toBe('github');
    expect(recommendStack(STATIC_NEEDS, { connected: ['github'], githubCodeReady: false }).stack.code).toBe('none');
  });

  it('a static internal site stays on Devr even with Railway connected; a public one goes to a connected Vercel', () => {
    expect(recommendStack(STATIC_NEEDS, connected('railway', 'github')).stack.compute).toBe('devr');
    expect(
      recommendStack({ ...STATIC_NEEDS, audience: 'public' }, connected('vercel'), { working: ALL_WORKING }).stack
        .compute,
    ).toBe('vercel');
    expect(recommendStack(STATIC_NEEDS, connected('vercel'), { working: ALL_WORKING }).stack.compute).toBe('devr');
  });

  it('MySQL and MongoDB apps on Railway get the matching Railway database', () => {
    const railway = connected('railway', 'github');
    expect(recommendStack({ ...nodeApp, engine: 'mysql' }, railway).stack.database).toBe('railway-mysql');
    expect(recommendStack({ ...nodeApp, database: 'document', engine: 'mongo' }, railway).stack.database).toBe(
      'railway-mongo',
    );
  });

  it('a Node app with Vercel and Neon connected is never put on Vercel', () => {
    const advice = recommendStack(nodeApp, connected('vercel', 'neon'), { working: ALL_WORKING });
    expect(advice.stack.compute).not.toBe('vercel');
    expect(advice.ready).toBe(false);
  });

  it('realtime servers avoid AWS App Runner (no websockets); company cloud only when connected', () => {
    const realtime = { ...nodeApp, realtime: true };
    const aws = recommendStack(realtime, connected('aws'), { working: ALL_WORKING });
    expect(aws.stack.compute).not.toBe('aws-app-runner');

    const plain = recommendStack(nodeApp, connected('aws'), { working: ALL_WORKING });
    expect(plain.stack).toMatchObject({ compute: 'aws-app-runner', database: 'aws-rds' });

    const nothing = recommendStack(nodeApp, connected(), { working: ALL_WORKING });
    const hosts = [nothing.stack.compute, ...nothing.alternatives.map((item) => item.stack.compute)];
    expect(hosts).not.toContain('aws-app-runner');
    expect(hosts).not.toContain('cloud-run');
    expect(hosts).not.toContain('dokploy');
  });

  it('a team with its own Dokploy server keeps full apps and their databases there', () => {
    const advice = recommendStack(nodeApp, connected('dokploy'), { working: ALL_WORKING });
    expect(advice.stack).toMatchObject({ compute: 'dokploy', database: 'dokploy-database' });
    expect(advice.ready).toBe(true);
  });

  it('files go to the compute’s own cloud when the host has no lasting disk', () => {
    const advice = recommendStack({ ...nodeApp, uploads: true }, connected('google-cloud'), { working: ALL_WORKING });
    expect(advice.stack).toMatchObject({ compute: 'cloud-run', database: 'cloud-sql', files: 'gcs' });
  });

  it('never picks a coming-soon provider while a ready one fits; it may be an alternative that needs setup', () => {
    const advice = recommendStack(nodeApp, connected('railway', 'github'));
    expect(advice.stack.compute).toBe('railway');
    expect(advice.alternatives.length).toBeGreaterThan(0);

    for (const alternative of advice.alternatives) {
      expect(alternative.ready).toBe(false);
      expect(alternative.comingSoon).toBe(true);
      expect(alternative.needsSetup.length).toBeGreaterThan(0);
    }
  });

  it('gives at most two alternatives, each on a different host from the pick', () => {
    const advice = recommendStack(nodeApp, connected('railway', 'github'), { working: ALL_WORKING });
    expect(advice.alternatives.length).toBeLessThanOrEqual(2);
    expect(advice.alternatives.map((item) => item.stack.compute)).not.toContain(advice.stack.compute);
  });

  it('always returns a stack that passes the compatibility check for the app', () => {
    const needsList: AppNeeds[] = [STATIC_NEEDS, builtinApp, nodeApp, fastApi, frontEndWithAuth];

    for (const needs of needsList) {
      for (const ids of [[], ['railway', 'github'], ['vercel', 'supabase'], ['aws'], ['dokploy']] as ConnectionId[][]) {
        const advice = recommendStack(needs, connected(...ids), { working: ALL_WORKING });
        expect(compatibilityProblems(advice.stack, needs), `${needsReason(needs)} / ${ids}`).toEqual([]);
      }

      const today = recommendStack(needs, connected('railway', 'github'));

      if (today.ready) {
        expect(hasBlockingIssue(checkStack(today.stack)), needsReason(needs)).toBe(false);
      }
    }
  });

  it('is deterministic', () => {
    const one = recommendStack(nodeApp, connected('railway', 'github', 'supabase'), { working: ALL_WORKING });
    const two = recommendStack(nodeApp, connected('supabase', 'github', 'railway'), { working: ALL_WORKING });
    expect(one).toEqual(two);
  });
});

describe('compatibility', () => {
  it('explains in plain words why a stack can’t run an app', () => {
    const vercel: Stack = { code: 'none', compute: 'vercel', database: 'neon', files: 'devr' };
    expect(compatibilityProblems(vercel, fastApi)[0].message).toContain('not a Python (FastAPI) server');
    expect(compatibilityProblems(simple, nodeApp)[0].message).toContain('not its own server that keeps running');
    expect(
      compatibilityProblems({ ...simple, compute: 'railway', database: 'railway-postgres' }, builtinApp)[0].message,
    ).toContain('only run on the Devr app host');
  });

  it('a front end can’t use a server-only database; Railway databases stay on Railway', () => {
    expect(
      compatibilityProblems({ code: 'none', compute: 'vercel', database: 'neon', files: 'devr' }, frontEndWithAuth)
        .map((item) => item.message)
        .join(' '),
    ).toContain('A front end can’t use Neon on its own');
    expect(
      compatibilityProblems(
        { code: 'none', compute: 'render', database: 'railway-postgres', files: 'devr' },
        nodeApp,
      )[0].message,
    ).toBe('Railway Postgres is only reachable from apps on Railway.');
  });

  it('checks the database engine and lasting disks', () => {
    const mongoApp = { ...nodeApp, database: 'document' as const, engine: 'mongo' as const };
    expect(
      compatibilityProblems(
        { code: 'github', compute: 'railway', database: 'railway-postgres', files: 'devr' },
        mongoApp,
      )[0].message,
    ).toContain('doesn’t store MongoDB data');
    expect(
      compatibilityProblems(
        { code: 'none', compute: 'cloud-run', database: 'cloud-sql', files: 'devr' },
        { ...nodeApp, uploads: true },
      )[0].message,
    ).toContain('no lasting disk');
  });

  it('Railway MySQL and MongoDB need Railway too (today’s check)', () => {
    const issues = checkStack({ code: 'none', compute: 'devr', database: 'railway-mysql', files: 'devr' });
    expect(issues.map((issue) => issue.message)).toContain(
      'Railway MySQL is only reachable from apps that run on Railway.',
    );
  });
});

describe('what an app needs', () => {
  it('reads the server, database and features from the project files', () => {
    const files = {
      '/home/project/package.json': JSON.stringify({
        dependencies: {
          hono: '4',
          '@hono/node-server': '1',
          'drizzle-orm': '1',
          pg: '8',
          'socket.io': '4',
          multer: '1',
        },
      }),
    };

    expect(deriveAppNeeds(files)).toMatchObject({
      server: 'node',
      database: 'relational',
      engine: 'postgres',
      realtime: true,
      uploads: true,
    });
  });

  it('reads Python apps and MongoDB', () => {
    expect(deriveAppNeeds({ 'requirements.txt': 'fastapi==0.115\nuvicorn\nmotor>=3\n' })).toMatchObject({
      server: 'python',
      database: 'document',
      engine: 'mongo',
    });
    expect(deriveAppNeeds({ 'pyproject.toml': '[project]\ndependencies = ["fastapi>=0.1", "asyncpg"]' })).toMatchObject(
      {
        server: 'python',
        engine: 'postgres',
      },
    );
  });

  it('reads the built-in backend: data, uploads, sign-in and Devr-only access', () => {
    const backend = JSON.stringify({
      roles: ['admin'],
      collections: { orders: { rules: {} } },
      files: { upload: ['users'] },
      devr: { enabled: true, only: true },
    });

    expect(
      deriveAppNeeds(
        { 'package.json': '{"dependencies":{"react":"19"}}', 'studio.backend.json': backend },
        { needs: { ...DEFAULT_NEEDS, audience: 'public' } },
      ),
    ).toMatchObject({
      server: 'none',
      builtinBackend: true,
      engine: 'builtin',
      uploads: true,
      signIn: true,
      audience: 'internal',
    });
  });

  it('uses the brief before there is code, and its audience and scale always', () => {
    const brief = {
      stack: { app: 'React + FastAPI' as const, database: 'MySQL' as const },
      needs: { audience: 'public' as const, scale: 'large' as const, signIn: false, uploads: true, realtime: true },
    };

    expect(deriveAppNeeds(null, brief)).toMatchObject({
      server: 'python',
      engine: 'mysql',
      audience: 'public',
      scale: 'large',
      uploads: true,
      realtime: true,
    });

    // The code that exists wins over the brief's stack.
    expect(deriveAppNeeds({ 'package.json': '{"dependencies":{"express":"5","mysql2":"3"}}' }, brief)).toMatchObject({
      server: 'node',
      engine: 'mysql',
      audience: 'public',
    });
  });

  it('round-trips the brief’s structured needs through its document', () => {
    const brief = briefSchema.parse({
      title: 'Field reports',
      summary: 'Crews file reports with photos.',
      stack: { app: 'React + Node', database: 'Postgres', reason: 'Saves reports.' },
      needs: { audience: 'public', scale: 'medium', signIn: true, uploads: true, realtime: false },
      category: 'Operations',
    });

    const markdown = briefMarkdown(brief);

    expect(briefFactsFromMarkdown(markdown)).toEqual({
      stack: { app: 'React + Node', database: 'Postgres', reason: '' },
      needs: { audience: 'public', scale: 'medium', signIn: true, uploads: true, realtime: false },
      category: 'Operations',
    });
    expect(markdown).toContain('For the public, medium scale; needs sign-in, file uploads.');
    expect(briefFactsFromMarkdown('# Old brief\n\nNo facts here.')).toBeNull();
  });

  it('falls back to safe needs when the model leaves them out', () => {
    const brief = briefSchema.parse({ title: 'Notes', summary: 'Notes.' });
    expect(brief.needs).toEqual(DEFAULT_NEEDS);
  });
});

describe('how a stack is chosen (modes)', () => {
  it('a new workspace picks automatically; older setups keep their fixed stack', () => {
    expect(workspaceChoice({})).toEqual({ strategy: 'pick', mode: 'auto' });
    expect(workspaceChoice({ savedStack: simple })).toEqual({ strategy: 'fixed', mode: 'auto' });
    expect(workspaceChoice({ legacyRailway: true }).strategy).toBe('fixed');
    expect(workspaceChoice({ environmentPreset: 'simple', saved: { strategy: 'pick' } }).strategy).toBe('fixed');
    expect(workspaceChoice({ savedStack: simple, saved: { strategy: 'pick', mode: 'ask' } })).toEqual({
      strategy: 'pick',
      mode: 'ask',
    });
  });

  it('an app’s own choice wins; old per-app slots count as its own choice', () => {
    expect(effectiveChoice(null, {}, 'pick')).toBe('pick');
    expect(effectiveChoice(null, {}, 'fixed')).toBe('fixed');
    expect(effectiveChoice(null, { compute: 'railway' }, 'pick')).toBe('manual');
    expect(effectiveChoice('pick', { compute: 'railway' }, 'fixed')).toBe('pick');
    expect(effectiveChoice('manual', {}, 'pick')).toBe('manual');
  });

  it('the Publish panel asks, shows the pick, or shows the chosen stack', () => {
    const advice = recommendStack(nodeApp, connected('railway', 'github'));

    expect(publishPanelState({ choice: 'pick', needsAnswer: true, advice })).toBe('ask');
    expect(publishPanelState({ choice: 'pick', needsAnswer: false, advice })).toBe('picked');
    expect(publishPanelState({ choice: 'manual', needsAnswer: false, advice })).toBe('chosen');
    expect(publishPanelState({ choice: 'fixed', needsAnswer: false, advice: null })).toBe('chosen');
  });
});

describe('Pick for me where the platform runs hosting (Devr Cloud)', () => {
  it('offers only what works now, never something to connect', () => {
    const advice = recommendStack(nodeApp, connected(), { onlyReady: true });

    expect(advice.ready).toBe(true);
    expect(advice.stack.compute).toBe('devr');
    expect(advice.needsSetup).toEqual([]);
    expect(advice.alternatives.every((option) => option.ready && option.needsSetup.length === 0)).toBe(true);
  });

  it('offers a server of its own when the platform has one', () => {
    const advice = recommendStack(nodeApp, connected('railway', 'github'), { onlyReady: true });

    expect([advice.stack.compute, ...advice.alternatives.map((option) => option.stack.compute)]).toContain('railway');
  });

  it('still names what to connect where people connect their own (Community)', () => {
    const advice = recommendStack(nodeApp, connected());

    expect([advice, ...advice.alternatives].some((option) => option.needsSetup.length > 0)).toBe(true);
  });
});
