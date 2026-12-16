import { describe, expect, it } from 'vitest';
import { EMPTY_AUTO_FIX, MAX_AUTO_FIXES, alertSignature, recordAutoFix } from './auto-fix';
import {
  decideQaNext,
  mergeQaReports,
  qaFinalSummary,
  qaFixAlert,
  qaFixMessage,
  qaHeadline,
  qaNotCovered,
  QA_FIX_INSTRUCTION,
  QA_REPEATED_NOTE,
} from './qa-report';
import type { QaCheckResult, QaReport } from './qa-runner';

const passed = (id: string): QaCheckResult => ({ id, title: id, kind: 'screen', status: 'passed' });

const failed = (id: string, observed = 'It isn’t there'): QaCheckResult => ({
  id,
  title: `Title ${id}`,
  kind: 'flow',
  status: 'failed',
  note: observed,
  evidence: {
    step: 'Check “Devr test 12345” is shown',
    expected: '“Devr test 12345” appears on screen',
    observed,
    consoleErrors: ['TypeError: x is undefined'],
    failedRequests: ['POST /api/items returned 500'],
  },
});

const report = (results: QaCheckResult[], scope: QaReport['scope'] = 'full'): QaReport => ({
  results,
  scope,
  planSource: 'model',
  startedAt: 0,
  finishedAt: 1,
  timedOut: false,
});

describe('QA report', () => {
  it('sums up in one plain line', () => {
    expect(qaHeadline(report([passed('a'), passed('b')]))).toBe('Checked 2 things · all passed');
    expect(
      qaHeadline(
        report([passed('a'), failed('b'), failed('c'), { id: 'd', title: 'd', kind: 'criterion', status: 'skipped' }]),
      ),
    ).toBe('Checked 3 things · 1 passed · 2 need fixing: Title b, Title c · 1 not checked');
    expect(qaHeadline(report([]))).toBe('Nothing to check yet');
  });

  it('turns failures into a fix request with step, expected, observed and errors', () => {
    const message = qaFixMessage(
      report([passed('a'), failed('b')]),
      1,
      recordAutoFix(EMPTY_AUTO_FIX, qaFixAlert(report([failed('b')]))),
    );

    expect(message).toContain(`Auto-fix 1/${MAX_AUTO_FIXES}`);
    expect(message).toContain('1 check failed');
    expect(message).toContain(QA_FIX_INSTRUCTION);
    expect(message).toContain('1. Title b');
    expect(message).toContain('Step: Check “Devr test 12345” is shown');
    expect(message).toContain('Expected: “Devr test 12345” appears on screen');
    expect(message).toContain('Observed: It isn’t there');
    expect(message).toContain('Console errors: TypeError: x is undefined');
    expect(message).toContain('Failed requests: POST /api/items returned 500');
    expect(message).not.toContain(QA_REPEATED_NOTE);
    expect(message).not.toContain('Title a');
  });

  it('says so when the same failures come back (random test values ignored)', () => {
    const first = report([failed('b')]);

    const again = report([
      { ...failed('b'), evidence: { ...failed('b').evidence!, step: 'Check “Devr test 99999” is shown' } },
    ]);

    let state = recordAutoFix(EMPTY_AUTO_FIX, qaFixAlert(first));
    state = recordAutoFix(state, qaFixAlert(again));

    expect(alertSignature(qaFixAlert(first))).toBe(alertSignature(qaFixAlert(again)));
    expect(qaFixMessage(again, 2, state)).toContain(QA_REPEATED_NOTE);
  });

  it('lays a re-check over the last full run', () => {
    const full = report([passed('a'), failed('b'), failed('c')]);
    const merged = mergeQaReports(full, report([passed('b'), failed('c')], 'recheck'));

    expect(merged.results.map((result) => `${result.id}:${result.status}`)).toEqual([
      'a:passed',
      'b:passed',
      'c:failed',
    ]);
    expect(mergeQaReports(null, full)).toBe(full);
  });
});

describe('what the check did not test', () => {
  it('always names what is out of reach, and the kinds of checks that did not run', () => {
    const lines = qaNotCovered(report([passed('a')]));

    expect(lines).toContain('Phone-size screens.');
    expect(lines.some((line) => line.startsWith('Your live app and the data people saved'))).toBe(true);
    expect(lines.some((line) => line.startsWith('Database updates on publish'))).toBe(true);
  });

  it('leaves out what did run, and says when a run was only a re-check', () => {
    const phone: QaCheckResult = { id: 'm', title: 'Phone', kind: 'mobile', status: 'passed' };
    const lines = qaNotCovered(report([phone], 'recheck'));

    expect(lines).not.toContain('Phone-size screens.');
    expect(lines[0]).toMatch(/only re-checked/);
  });
});

describe('QA stop conditions', () => {
  const base = { attemptsUsed: 0, canFix: true, signatures: [] as string[] };

  it('finishes when everything passes, and asks for a final full pass after a good re-check', () => {
    expect(decideQaNext({ ...base, phase: 'full', report: report([passed('a')]) })).toEqual({
      action: 'done',
      outcome: 'passed',
    });
    expect(decideQaNext({ ...base, phase: 'recheck', report: report([passed('a')]) })).toEqual({
      action: 'final-pass',
    });
    expect(decideQaNext({ ...base, phase: 'final', report: report([passed('a')]) })).toEqual({
      action: 'done',
      outcome: 'passed',
    });
  });

  it('fixes failures while the budget lasts', () => {
    expect(decideQaNext({ ...base, phase: 'full', report: report([failed('a')]) })).toEqual({ action: 'fix' });
    expect(
      decideQaNext({ ...base, phase: 'recheck', attemptsUsed: MAX_AUTO_FIXES - 1, report: report([failed('a')]) }),
    ).toEqual({
      action: 'fix',
    });
    expect(
      decideQaNext({ ...base, phase: 'recheck', attemptsUsed: MAX_AUTO_FIXES, report: report([failed('a')]) }),
    ).toEqual({
      action: 'done',
      outcome: 'needs-attention',
    });
  });

  it('stops early when the same failures came back twice', () => {
    const failing = report([failed('a')]);
    const signature = alertSignature(qaFixAlert(failing));

    expect(
      decideQaNext({
        ...base,
        phase: 'recheck',
        attemptsUsed: 2,
        maxAttempts: 5,
        signatures: [signature, signature],
        report: failing,
      }),
    ).toEqual({
      action: 'done',
      outcome: 'stuck',
    });
  });

  it('only reports when fixing is not allowed', () => {
    expect(decideQaNext({ ...base, canFix: false, phase: 'full', report: report([failed('a')]) })).toEqual({
      action: 'done',
      outcome: 'not-fixable',
    });
  });

  it('ends with an honest summary', () => {
    expect(
      qaFinalSummary({ report: report([passed('a')]), outcome: 'passed', fixed: ['Adding a task'], rounds: 1 }),
    ).toBe('Everything Devr checked works. Devr fixed 1 problem along the way: Adding a task.');

    const left = qaFinalSummary({
      report: report([passed('a'), failed('b', 'The page is 640px wide')]),
      outcome: 'needs-attention',
      fixed: [],
      rounds: 3,
    });
    expect(left).toContain('1 thing still needs attention: Title b (The page is 640px wide)');
    expect(left).toContain('Devr tried 3 automatic fixes');
    expect(qaFinalSummary({ report: report([failed('b')]), outcome: 'stuck', fixed: [], rounds: 2 })).toContain(
      'kept coming back',
    );
  });
});
