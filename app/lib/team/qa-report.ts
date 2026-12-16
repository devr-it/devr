import { alertSignature, MAX_AUTO_FIXES, type AutoFixState } from '~/lib/team/auto-fix';
import type { QaCheckResult, QaReport } from '~/lib/team/qa-runner';
import type { ActionAlert } from '~/types/actions';

/*
 * QA results in plain language, the fix request they become, and when the
 * automatic loop stops. The wording lives in the small constants below so it
 * can be tuned without touching the logic.
 */

export const QA_ALERT_TITLE = 'The app check found problems';

/** Instruction sent with the failed checks; the evidence block follows it. */
export const QA_FIX_INSTRUCTION =
  'Find the root cause of each failed check and fix it in the code, then make sure the app starts and these steps work. Keep everything that already works. If a check expects something the product should not do, say so in one line instead of changing it. Where the app uses the browser’s alert(), confirm() or prompt(), replace every use with its own dialog or toast.';

export const QA_REPEATED_NOTE =
  'The previous fix did not work: these same checks failed again in the same way. Do not repeat that fix; look for a different cause.';

export const QA_FIX_HEADER = (attempt: number, max: number, failed: number) =>
  `*Auto-fix ${attempt}/${max}: Devr tested the app and ${failed === 1 ? '1 check' : `${failed} checks`} failed.*`;

/** Sent when brief goals are not in the app yet: the build carries on instead of a bug fix. */
export const QA_CONTINUE_INSTRUCTION =
  "Keep building the app from the product brief: these goals from it are not in the app yet. Build each one completely (its screen, the data it saves and its actions, behind the existing sign-in), then run the app and check it. Keep everything that already works and do not start over. If something in the project (an error, a crash, a starter file) is in the way, fix it and keep going. This request came from Devr, not the person, so don't ask them anything unless only they can provide it (a key, an account, a decision).";

export const QA_MISSING_HEADER = (attempt: number, max: number, missing: number) =>
  `*Auto-fix ${attempt}/${max}: Devr checked the app against the product brief and ${
    missing === 1 ? '1 goal is' : `${missing} goals are`
  } not built yet.*`;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function qaCounts(report: QaReport) {
  const passed = report.results.filter((result) => result.status === 'passed');
  const failed = report.results.filter((result) => result.status === 'failed');
  const skipped = report.results.filter((result) => result.status === 'skipped');
  const goals = report.results.filter((result) => result.goal);
  const missing = failed.filter((result) => result.missing);
  const broken = failed.filter((result) => !result.missing);

  return { checked: passed.length + failed.length, passed, failed, skipped, goals, missing, broken };
}

const listTitles = (results: QaCheckResult[]) =>
  `${results
    .slice(0, 3)
    .map((result) => result.title)
    .join(', ')}${results.length > 3 ? '…' : ''}`;

/*
 * "Checked 9 things · 7 passed · 2 need fixing: Adding a task, Phone screens",
 * or, while goals from the brief are missing, "3 of 9 goals work · 6 missing".
 */
export function qaHeadline(report: QaReport): string {
  const { checked, passed, failed, skipped, goals, missing, broken } = qaCounts(report);

  if (missing.length > 0) {
    const working = goals.filter((result) => result.status === 'passed').length;
    const parts = [`${working} of ${plural(goals.length, 'goal')} ${working === 1 ? 'works' : 'work'}`];

    parts.push(`${missing.length} missing`);

    if (broken.length > 0) {
      parts.push(`${broken.length} ${broken.length === 1 ? 'needs' : 'need'} fixing: ${listTitles(broken)}`);
    }

    if (skipped.length > 0) {
      parts.push(`${skipped.length} not checked`);
    }

    return parts.join(' · ');
  }

  if (checked === 0) {
    return skipped.length > 0
      ? `Couldn't check the app this time (${plural(skipped.length, 'check')} skipped)`
      : 'Nothing to check yet';
  }

  const parts = [`Checked ${plural(checked, 'thing')}`];

  if (failed.length === 0) {
    parts.push(checked === 1 ? 'passed' : 'all passed');
  } else {
    parts.push(`${passed.length} passed`);
    parts.push(`${failed.length} ${failed.length === 1 ? 'needs' : 'need'} fixing: ${listTitles(failed)}`);
  }

  if (skipped.length > 0) {
    parts.push(`${skipped.length} not checked`);
  }

  return parts.join(' · ');
}

/**
 * What the app check did not test, said plainly next to what it did: it runs
 * in the preview with test data, so some things are never covered by it.
 */
export function qaNotCovered(report: QaReport): string[] {
  const ran = (kind: QaCheckResult['kind']) =>
    report.results.some((result) => result.kind === kind && result.status !== 'skipped');

  const lines: string[] = [];

  if (report.scope === 'recheck') {
    lines.push('Everything else in the app: this run only re-checked what failed before.');
  }

  if (!ran('mobile')) {
    lines.push('Phone-size screens.');
  }

  if (!ran('persistence')) {
    lines.push('Whether saved data is still there after a reload.');
  }

  if (report.timedOut) {
    lines.push('Checks that did not start before the time ran out.');
  }

  lines.push(
    'Your live app and the data people saved in it: the check uses the preview and test data, then removes what it added.',
    'Database updates on publish: Devr checks those separately when you publish.',
    'Emails, payments and other outside services actually delivering.',
    'Other browsers and devices, and many people using the app at once.',
  );

  return lines;
}

function evidenceLines(result: QaCheckResult, index: number) {
  const evidence = result.evidence;
  const lines = [`${index + 1}. ${result.title}`];

  if (evidence) {
    lines.push(`   Step: ${evidence.step}`, `   Expected: ${evidence.expected}`, `   Observed: ${evidence.observed}`);

    if (evidence.consoleErrors.length > 0) {
      lines.push(`   Console errors: ${evidence.consoleErrors.join(' | ')}`);
    }

    if (evidence.failedRequests.length > 0) {
      lines.push(`   Failed requests: ${evidence.failedRequests.join(' | ')}`);
    }
  } else if (result.note) {
    lines.push(`   Observed: ${result.note}`);
  }

  return lines.join('\n');
}

/** The failed checks (not the missing goals) with their evidence, as the fix request's code block. */
export function qaEvidence(report: QaReport): string {
  return qaCounts(report)
    .broken.map((result, index) => evidenceLines(result, index))
    .join('\n\n')
    .slice(0, 6000);
}

/** The missing brief goals, one per line, exactly as the brief words them. */
export function qaMissingList(report: QaReport): string {
  return qaCounts(report)
    .missing.map((result) => `- ${result.goal ?? result.title}`)
    .join('\n')
    .slice(0, 4000);
}

/** The failures as an alert, so auto-fix can record and compare rounds like any other error. */
export function qaFixAlert(report: QaReport): ActionAlert {
  const { failed } = qaCounts(report);

  const missing = qaMissingList(report);
  const evidence = qaEvidence(report);

  return {
    type: 'preview',
    source: 'preview',
    title: QA_ALERT_TITLE,
    description: failed.map((result) => `${result.id}: ${result.evidence?.observed ?? result.note ?? ''}`).join('\n'),
    content: [missing && `Missing from the brief:\n${missing}`, evidence].filter(Boolean).join('\n\n'),
  };
}

export function qaFixMessage(report: QaReport, attempt: number, state: AutoFixState): string {
  const alert = qaFixAlert(report);
  const repeated = state.signatures.slice(0, -1).includes(alertSignature(alert));
  const { missing, broken } = qaCounts(report);
  const evidence = qaEvidence(report);

  const fixPart = evidence
    ? `${QA_FIX_INSTRUCTION}
\`\`\`text
${evidence}
\`\`\`
`
    : '';

  if (missing.length === 0) {
    return `${QA_FIX_HEADER(attempt, MAX_AUTO_FIXES, broken.length)}
${repeated ? `${QA_REPEATED_NOTE}\n` : ''}${fixPart}`;
  }

  // Missing goals: carry on building the brief, with the exact list; any broken checks follow.
  return `${QA_MISSING_HEADER(attempt, MAX_AUTO_FIXES, missing.length)}
${repeated ? 'These same goals were still missing after the last round: build them now, one by one.\n' : ''}${QA_CONTINUE_INSTRUCTION}

${qaMissingList(report)}
${broken.length > 0 ? `\nAlso, ${plural(broken.length, 'check')} failed. ${fixPart}` : ''}`;
}

/*
 * The loop after each run:
 *   full or final pass  → all passed: done; failures: fix
 *   recheck (failed only) → all passed: one final full pass; failures: fix again
 * It stops when the fix budget is spent, when the same failures came back
 * twice after fixing, or when fixing isn't allowed here.
 */
export type QaPhase = 'full' | 'recheck' | 'final';
export type QaOutcome = 'passed' | 'needs-attention' | 'stuck' | 'not-fixable';
export type QaDecision = { action: 'fix' } | { action: 'final-pass' } | { action: 'done'; outcome: QaOutcome };

export function decideQaNext(input: {
  phase: QaPhase;
  report: QaReport;
  attemptsUsed: number;
  maxAttempts?: number;
  canFix: boolean;
  signatures: string[];
}): QaDecision {
  const { failed } = qaCounts(input.report);

  if (failed.length === 0) {
    return input.phase === 'recheck' ? { action: 'final-pass' } : { action: 'done', outcome: 'passed' };
  }

  if (!input.canFix) {
    return { action: 'done', outcome: 'not-fixable' };
  }

  if (input.attemptsUsed >= (input.maxAttempts ?? MAX_AUTO_FIXES)) {
    return { action: 'done', outcome: 'needs-attention' };
  }

  const signature = alertSignature(qaFixAlert(input.report));

  if (input.signatures.filter((previous) => previous === signature).length >= 2) {
    return { action: 'done', outcome: 'stuck' };
  }

  return { action: 'fix' };
}

/** What the person reads when the loop ends: honest about anything left. */
export function qaFinalSummary(input: {
  report: QaReport;
  outcome: QaOutcome;
  fixed: string[];
  rounds: number;
}): string {
  const { failed, missing, broken } = qaCounts(input.report);

  const fixed =
    input.fixed.length > 0
      ? ` Devr fixed ${plural(input.fixed.length, 'problem')} along the way: ${input.fixed.join(', ')}.`
      : '';

  if (input.outcome === 'passed') {
    return `Everything Devr checked works.${fixed}`;
  }

  const left = broken
    .slice(0, 3)
    .map((result) => `${result.title} (${result.evidence?.observed ?? result.note ?? 'failed'})`)
    .join('; ');

  const why =
    input.outcome === 'stuck'
      ? 'The same problem kept coming back, so Devr stopped retrying.'
      : input.outcome === 'needs-attention'
        ? `Devr tried ${input.rounds} automatic ${input.rounds === 1 ? 'fix' : 'fixes'} and this is still not right.`
        : 'Devr did not change anything for this.';

  const missingLine =
    missing.length > 0
      ? `Not built yet from the brief: ${missing
          .slice(0, 4)
          .map((result) => result.goal ?? result.title)
          .join('; ')}${missing.length > 4 ? ` and ${missing.length - 4} more` : ''}. `
      : '';

  const brokenLine =
    broken.length > 0
      ? `${plural(broken.length, 'thing')} still ${broken.length === 1 ? 'needs' : 'need'} attention: ${left}. `
      : '';

  return `${missingLine}${brokenLine}${why}${fixed} ${
    missing.length > 0 && failed.length === missing.length
      ? 'Ask Devr to keep building, or tell it what to change.'
      : 'Tell Devr what you expect here, or ask it to try another way.'
  }`;
}

/** A re-check's results laid over the last full run, so the report always covers every check. */
export function mergeQaReports(base: QaReport | null, update: QaReport): QaReport {
  if (!base || update.scope === 'full') {
    return update;
  }

  const byId = new Map(update.results.map((result) => [result.id, result]));

  return {
    ...update,
    results: base.results.map((result) => byId.get(result.id) ?? result),
    scope: 'full',
  };
}
