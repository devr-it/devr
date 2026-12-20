import { describe, expect, it } from 'vitest';
import { EMPTY_AUTO_FIX, MAX_AUTO_FIXES, recordAutoFix, type AutoFixState } from './auto-fix';
import { briefMarkdown, briefSchema } from './brief';
import { QaCycleController } from './qa-cycle';
import { deterministicQaPlan, mergeQaPlan, qaBriefFromMarkdown } from './qa-plan';
import { QaCommandError, type QaArgs, type QaCommand } from './qa-protocol';
import { decideQaNext, qaCounts, qaFinalSummary, qaFixAlert, qaFixMessage, qaHeadline } from './qa-report';
import { runQaPlan, type QaDriver } from './qa-runner';
import type { QaView } from '~/lib/stores/qa';

/*
 * Live finding: for "a leave request tracker for my team" the AI stopped with
 * only the starter's sign-in screen, and the app check said "Checked 11
 * things · all passed". Every goal in the brief must be checked, and a goal
 * the app doesn't have fails as missing.
 */

const brief = qaBriefFromMarkdown(
  briefMarkdown(
    briefSchema.parse({
      title: 'Leave tracker',
      summary: 'Request time off and approve it as a team.',
      screens: [
        'Leave requests — submit time off and see its status',
        'Approvals — managers approve or decline requests',
        'Team calendar — who is off when',
      ],
      flows: ['Request leave — pick dates and a reason'],
      criteria: [
        'An employee can request leave for a date range',
        'A manager can approve or decline a request',
        'Approved leave shows on the team calendar',
      ],
      roles: ['Managers approve requests'],
    }),
  ),
)!;

// The Full stack starter as it was left: a sign-in gate, the sign-in screen and its API helper.
const signInOnly = {
  'src/App.tsx': `
    import { SignIn } from './SignIn';
    export default function App() {
      const { user } = useSession();
      return user ? <main className="dark:bg-gray-900"><h1>Welcome</h1></main> : <SignIn />;
    }`,
  'src/SignIn.tsx': `
    export function SignIn() {
      return (<form onSubmit={submit}><label>Email<input name="email" required /></label>
        <label>Password<input name="password" type="password" required /></label>
        <button type="submit">Sign in</button></form>);
    }`,
  'src/lib/api.ts': `export async function request(path: string, init?: RequestInit) { return fetch(path, init); }`,
  'server/index.ts': `import { Hono } from 'hono'; app.get('/api/health', (c) => c.json({ ok: true }));`,
};

/** A healthy sign-in page: it loads, fits, has no errors, and has none of the brief's screens. */
function signInPage(): QaDriver {
  return {
    async send(cmd: QaCommand, args: QaArgs = {}) {
      switch (cmd) {
        case 'snapshot':
          return { blank: false, text: 'Sign in Email Password' };
        case 'diagnostics':
          return { errors: [], console: [], failed: [], writes: [], storage: [] };
        case 'layout':
          return { scrollWidth: 375, viewportWidth: 375 };
        case 'contrast':
          return { lowCount: 0, low: [] };
        case 'request':
          return { status: 200, body: '{"ok":true}' };
        case 'findText':
          return { found: Boolean(args.absent) };
        case 'validation':
          return { invalid: 2 };
        case 'click':
          throw new QaCommandError(`NOT_FOUND: no button or link named "${String(args.name)}"`);
        default:
          return {};
      }
    },
    open: async () => undefined,
    reload: async () => undefined,
    setViewport: async () => undefined,
    setScheme: async () => undefined,
  };
}

describe('QA checks the brief, not only what the app shows', () => {
  it('gives every brief screen and acceptance criterion a check', () => {
    const plan = deterministicQaPlan({ brief, files: signInOnly });
    const goals = plan.checks.filter((check) => check.goal).map((check) => check.goal);

    expect(goals).toEqual([...brief.screens, ...brief.criteria]);
  });

  it('fails a sign-in-only app with every brief goal missing, never "all passed"', async () => {
    const plan = deterministicQaPlan({ brief, files: signInOnly });
    const report = await runQaPlan(plan, signInPage(), { files: signInOnly, random: () => 0.5 });
    const { missing, goals } = qaCounts(report);

    expect(goals).toHaveLength(6);
    expect(missing).toHaveLength(6);
    expect(missing[0]).toMatchObject({
      status: 'failed',
      missing: true,
      note: 'Missing: Leave requests — submit time off and see its status',
    });

    // The starter's own checks pass, yet the headline is honest about the brief.
    expect(report.results.find((result) => result.id === 'load')?.status).toBe('passed');
    expect(qaHeadline(report)).toMatch(/^0 of 6 goals work · 6 missing/);
    expect(qaHeadline(report)).not.toContain('all passed');

    // Missing goals start an automatic round, counted against the same cap.
    expect(decideQaNext({ phase: 'full', report, attemptsUsed: 0, canFix: true, signatures: [] })).toEqual({
      action: 'fix',
    });
    expect(decideQaNext({ phase: 'full', report, attemptsUsed: MAX_AUTO_FIXES, canFix: true, signatures: [] })).toEqual(
      { action: 'done', outcome: 'needs-attention' },
    );

    // The round is a precise "keep building" request listing each missing goal.
    const state = recordAutoFix(EMPTY_AUTO_FIX, qaFixAlert(report));
    const message = qaFixMessage(report, 1, state);

    expect(message).toContain(`Auto-fix 1/${MAX_AUTO_FIXES}`);
    expect(message).toContain('6 goals are not built yet');
    expect(message).toContain('Keep building the app from the product brief');

    for (const goal of [...brief.screens, ...brief.criteria]) {
      expect(message).toContain(`- ${goal}`);
    }

    expect(qaFinalSummary({ report, outcome: 'needs-attention', fixed: [], rounds: 3 })).toContain(
      'Not built yet from the brief: Leave requests',
    );
  });

  it('counts goals that work once the screens exist', async () => {
    const built = {
      ...signInOnly,
      'src/App.tsx': `
        import { Routes, Route, Link } from 'react-router-dom';
        export default function App() {
          return (<><Link to="/requests">Leave requests</Link><Link to="/approvals">Approvals</Link>
            <Routes><Route path="/requests" element={<LeaveRequests/>}/><Route path="/approvals" element={<Approvals/>}/></Routes></>);
        }`,
    };

    const plan = deterministicQaPlan({ brief, files: built });
    const report = await runQaPlan(plan, signInPage(), { files: built, random: () => 0.5 });
    const { missing } = qaCounts(report);

    // The calendar is still not built; the two screens with routes open; criteria can't be judged here.
    expect(missing.map((result) => result.goal)).toEqual(['Team calendar — who is off when']);
    expect(qaHeadline(report)).toMatch(/^2 of 6 goals work · 1 missing/);
  });

  it('trusts the model on what is missing and keeps fallback checks for goals it left out', () => {
    const plan = mergeQaPlan({
      brief,
      files: signInOnly,
      model: [
        {
          title: 'Approvals',
          kind: 'screen',
          goal: 'Approvals — managers approve or decline requests',
          missing: true,
          steps: [],
        },
        {
          title: 'Requesting leave',
          kind: 'flow',
          steps: [
            { do: 'goto', path: '/' },
            { do: 'click', name: 'Request leave' },
          ],
        },
      ],
    });

    const approvals = plan.checks.filter((check) => check.goal === brief.screens[1]);
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ source: 'model', missing: true, steps: [] });

    // Every other goal is still covered by a fallback check.
    for (const goal of [brief.screens[0], brief.screens[2], ...brief.criteria]) {
      expect(plan.checks.some((check) => check.goal === goal)).toBe(true);
    }
  });

  it('sends missing goals as a keep-building round, then plans again from the new code', async () => {
    let files: Record<string, string> = signInOnly;
    let autoFix: AutoFixState = EMPTY_AUTO_FIX;
    let plans = 0;

    const fixes: string[] = [];
    const views: QaView[] = [];

    const controller = new QaCycleController({
      previewUrl: async () => 'https://app.test',
      files: () => files,
      buildPlan: async () => {
        plans++;
        return deterministicQaPlan({ brief, files });
      },
      run: (plan, _url, options) => runQaPlan(plan, signInPage(), { ...options, random: () => 0.5 }),
      canRun: () => true,
      busy: () => false,
      autoFix: () => autoFix,
      sendFix(alert, message) {
        autoFix = recordAutoFix(autoFix, alert);
        fixes.push(message(autoFix.attempts, autoFix));
      },
      setView: (view) => views.push(view),
      setActive: () => undefined,
      sleep: async () => undefined,
    });

    await controller.afterTurn(true);
    expect(fixes).toHaveLength(1);
    expect(fixes[0]).toContain('- Team calendar — who is off when');
    expect(views.at(-1)).toMatchObject({ status: 'fixing', round: 1 });

    // The build carried on and added every screen.
    files = {
      ...signInOnly,
      'src/App.tsx': `
        <Route path="/requests" element={<LeaveRequests/>}/><Route path="/approvals" element={<Approvals/>}/>
        <Route path="/calendar" element={<TeamCalendar/>}/>
        {requests.length === 0 ? <p>No requests yet</p> : null}`,
    };
    await controller.afterTurn(true);

    expect(plans).toBe(2);
    expect(fixes).toHaveLength(1);

    const done = views.at(-1);
    expect(done).toMatchObject({ status: 'done', outcome: 'passed' });
    expect(done && 'report' in done && qaCounts(done.report).missing).toEqual([]);
  });
});
