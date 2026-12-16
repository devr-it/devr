import { describe, expect, it } from 'vitest';
import { briefMarkdown, briefSchema } from './brief';
import {
  deterministicQaPlan,
  mergeQaPlan,
  parseModelQaPlan,
  projectFacts,
  qaBriefFromMarkdown,
  qaFilesDigest,
  qaStepSchema,
  routeForScreen,
  shortName,
} from './qa-plan';

const brief = qaBriefFromMarkdown(
  briefMarkdown(
    briefSchema.parse({
      title: 'Team tasks',
      summary: 'Track the team’s tasks.',
      screens: ['Task list — every open task', 'Team members: who is on the team', 'Settings'],
      flows: ['Add a task — title, owner, due date', 'Finish a task'],
      criteria: ['A task added on one laptop shows on another'],
      roles: ['Admins manage members'],
    }),
  ),
)!;

const reactFiles = {
  'src/App.tsx': `
    import { Routes, Route, Link } from 'react-router-dom';
    export default function App() {
      return (<div className="dark:bg-gray-900"><Link to="/tasks">Tasks</Link><Link to="/members">Team</Link>
        <Routes><Route path="/" element={<Home/>}/><Route path="/tasks" element={<Tasks/>}/><Route path="/members" element={<Members/>}/></Routes></div>);
    }`,
  'src/pages/Tasks.tsx': `export function Tasks() { return tasks.length === 0 ? <p>No tasks yet</p> : <form><input name="title"/></form>; }`,
  'server/index.ts': `import express from 'express'; app.get('/api/health', (_req, res) => res.json({ ok: true }));`,
  'node_modules/x/index.js': `<form>`,
};

describe('QA brief and facts', () => {
  it('reads screens, flows, criteria and roles from the brief document', () => {
    expect(brief.title).toBe('Team tasks');
    expect(brief.screens).toHaveLength(3);
    expect(brief.flows[0]).toContain('Add a task');
    expect(brief.criteria).toEqual(['A task added on one laptop shows on another']);
    expect(brief.roles).toEqual(['Admins manage members']);
    expect(qaBriefFromMarkdown('')).toBeNull();
  });

  it('finds routes, the server, the health route, dark mode and empty states in the files', () => {
    const facts = projectFacts(reactFiles);
    expect(facts.routes).toEqual(expect.arrayContaining(['/', '/tasks', '/members']));
    expect(facts.fullStack).toBe(true);
    expect(facts.healthPath).toBe('/api/health');
    expect(facts.darkMode).toBe(true);
    expect(facts.hasForms).toBe(true);
    expect(facts.emptyStateInCode).toBe(true);
  });

  it('reads Next.js file routes and ignores api routes', () => {
    const facts = projectFacts({
      'app/page.tsx': 'export default function Page() { return <main/>; }',
      'app/projects/page.tsx': 'export default function Page() { return <main/>; }',
      'app/api/health/route.ts': 'export function GET() { return Response.json({ ok: true }); }',
    });
    expect(facts.routes).toEqual(expect.arrayContaining(['/projects']));
    expect(facts.routes.some((route) => route.startsWith('/api'))).toBe(false);
    expect(facts.healthPath).toBe('/api/health');
    expect(facts.fullStack).toBe(true);
  });

  it('matches screen names to routes by shared words', () => {
    expect(shortName('Team members: who is on the team')).toBe('Team members');
    expect(shortName('Task list — every task')).toBe('Task list');
    expect(shortName('The board screen — drag cards')).toBe('board');
    expect(routeForScreen('Team members', ['/', '/tasks', '/members'])).toBe('/members');
    expect(routeForScreen('Settings', ['/', '/tasks'])).toBeNull();
  });
});

describe('deterministic QA plan', () => {
  it('builds checks from the brief and the files', () => {
    const plan = deterministicQaPlan({ brief, files: reactFiles });
    const ids = plan.checks.map((check) => check.id);

    expect(plan.source).toBe('deterministic');
    expect(ids).toEqual(
      expect.arrayContaining([
        'load',
        'health',
        'mobile',
        'dark-mode',
        'main-flow',
        'saved',
        'form-validation',
        'empty-state',
      ]),
    );

    // A screen with a route is opened directly; one named in the code is reached by a soft click.
    const members = plan.checks.find((check) => check.id === 'screen-team-members')!;
    expect(members.steps[0]).toEqual({ do: 'goto', path: '/members' });

    const withSettings = deterministicQaPlan({
      brief,
      files: { ...reactFiles, 'src/Settings.tsx': 'export function Settings() { return <h1>Settings</h1>; }' },
    });

    const settings = withSettings.checks.find((check) => check.id === 'screen-settings')!;
    expect(settings.steps[1]).toMatchObject({ do: 'click', name: 'Settings', soft: true });

    // A brief screen nothing in the code builds is a missing goal, not a guess to click.
    expect(plan.checks.find((check) => check.id === 'screen-settings')).toMatchObject({
      goal: 'Settings',
      missing: true,
      steps: [],
    });

    // Full-stack apps must save on the server, and the item must survive a reload.
    const saved = plan.checks.find((check) => check.id === 'saved')!;
    expect(saved.steps.map((step) => step.do)).toEqual(
      expect.arrayContaining(['expectSavedOnServer', 'reload', 'expectText']),
    );

    // Criteria the fallback can't verify are listed with no steps (reported as not checked).
    const criterion = plan.checks.find((check) => check.kind === 'criterion')!;
    expect(criterion.steps).toEqual([]);
  });

  it('leaves out health and dark mode when the app has neither, and works with no brief', () => {
    const plan = deterministicQaPlan({
      brief: null,
      files: { 'index.html': '<html><body><h1>Hello</h1></body></html>', 'main.js': 'console.log(1)' },
    });

    const ids = plan.checks.map((check) => check.id);

    expect(ids).toEqual(['load', 'mobile']);
  });

  it('only uses the step vocabulary (every step passes the schema)', () => {
    const plan = deterministicQaPlan({ brief, files: reactFiles });

    for (const check of plan.checks) {
      for (const step of check.steps) {
        expect(qaStepSchema.safeParse(step).success).toBe(true);
      }
    }
  });
});

describe('model QA plan', () => {
  const answer = JSON.stringify({
    checks: [
      {
        id: 'add-task',
        title: 'Adding a task',
        kind: 'flow',
        steps: [
          { do: 'goto', path: '/tasks' },
          { do: 'click', name: 'New task' },
          { do: 'fill', label: 'Title', value: '{token}' },
          { do: 'submit' },
          { do: 'expectText', text: '{token}' },
        ],
      },
    ],
  });

  it('parses the model answer, tolerating a fence', () => {
    expect(parseModelQaPlan(`\`\`\`json\n${answer}\n\`\`\``)).toHaveLength(1);
  });

  it('rejects anything outside the step vocabulary', () => {
    const bad = (step: unknown) =>
      parseModelQaPlan(JSON.stringify({ checks: [{ title: 'x', kind: 'flow', steps: [step] }] }));

    expect(bad({ do: 'eval', code: 'alert(1)' })).toBeNull();
    expect(bad({ do: 'goto', path: '//evil.example/steal' })).toBeNull();
    expect(bad({ do: 'goto', path: 'https://evil.example' })).toBeNull();
    expect(bad({ do: 'viewport', width: 10 })).toBeNull();
    expect(parseModelQaPlan('no json here')).toBeNull();
    expect(parseModelQaPlan('{"checks": []}')).toBeNull();
  });

  it('merges model checks over the baseline and keeps fallback kinds the model left out', () => {
    const plan = mergeQaPlan({ model: parseModelQaPlan(answer), brief, files: reactFiles });
    const ids = plan.checks.map((check) => check.id);

    expect(plan.source).toBe('model');
    expect(ids.slice(0, 4)).toEqual(['load', 'health', 'mobile', 'dark-mode']);
    expect(ids).toContain('m-add-task');
    expect(ids).not.toContain('main-flow'); // The model covered flows.
    expect(ids).toContain('saved'); // It did not cover persistence.
    expect(ids.some((id) => id.startsWith('screen-'))).toBe(true);
  });

  it('falls back to the deterministic plan when the model gave nothing usable', () => {
    expect(mergeQaPlan({ model: null, brief, files: reactFiles }).source).toBe('deterministic');
  });

  it('digests UI files for the model, entry files first and capped', () => {
    const digest = qaFilesDigest(reactFiles, 2000);
    expect(digest.indexOf('src/App.tsx')).toBeLessThan(digest.indexOf('src/pages/Tasks.tsx'));
    expect(digest).not.toContain('--- server/index.ts');
    expect(digest).not.toContain('--- node_modules');
    expect(digest.length).toBeLessThanOrEqual(2000);
  });
});
