import {
  hasEmptyState,
  missingNote,
  sourceFiles,
  type QaCheck,
  type QaKind,
  type QaPlan,
  type QaStep,
} from '~/lib/team/qa-plan';
import { isHarnessError, QaPageChangedError, withTimeout, type QaArgs, type QaCommand } from '~/lib/team/qa-protocol';

/*
 * Runs a QA plan against the app through a driver (the invisible QA frame in
 * the browser, a fake in tests). Every step and every check is time-boxed and
 * the whole run has a budget, so a stuck page can never hang the build.
 */

export interface QaDriver {
  send(cmd: QaCommand, args?: QaArgs, timeoutMs?: number): Promise<unknown>;

  /** A full page load of `path`; resolves when the page's QA agent says it is ready. */
  open(path: string): Promise<void>;
  reload(): Promise<void>;
  setViewport(width: number): Promise<void>;
  setScheme(scheme: 'light' | 'dark'): Promise<void>;
}

export type QaStatus = 'passed' | 'failed' | 'skipped';

export interface QaEvidence {
  step: string;
  expected: string;
  observed: string;
  consoleErrors: string[];
  failedRequests: string[];
}

export interface QaCheckResult {
  id: string;
  title: string;
  kind: QaKind;
  status: QaStatus;

  /** Plain-language reason for a skipped or failed check. */
  note?: string;
  evidence?: QaEvidence;

  /** The brief goal this check covers; `missing` when the app doesn't have it yet. */
  goal?: string;
  missing?: boolean;
}

export interface QaReport {
  results: QaCheckResult[];
  scope: 'full' | 'recheck';
  planSource: QaPlan['source'];
  startedAt: number;
  finishedAt: number;
  timedOut: boolean;
}

export interface QaRunOptions {
  files: Record<string, string>;

  /** Run only these checks (re-checking what failed). */
  only?: string[];
  scope?: QaReport['scope'];
  stepTimeoutMs?: number;

  /** Opening or reloading a page: the page load plus settling, so longer than other steps. */
  navTimeoutMs?: number;
  checkTimeoutMs?: number;

  /**
   * Why checks that add or change things can't run this time (the app's data
   * couldn't be copied first). Undefined: they run, and the browser storage
   * they share with the person's preview is put back afterwards.
   */
  writesBlocked?: string;
  budgetMs?: number;
  signal?: AbortSignal;
  now?: () => number;
  random?: () => number;
  onProgress?: (progress: { done: number; total: number; title: string }) => void;
}

export const DESKTOP_WIDTH = 1280;
export const STEP_TIMEOUT_MS = 15_000;

/*
 * Page loads in the preview can be slow (a dev server serving every module
 * again), so opening and reloading get the frame's own load wait (20s), the
 * settle that follows (up to 9s) and the reload hand-off (3s), with room to
 * spare. The outer box must never be shorter than what it contains, or a slow
 * but healthy page load reads as "No answer".
 */
export const NAV_STEP_TIMEOUT_MS = 35_000;
export const CHECK_TIMEOUT_MS = 90_000;
export const RUN_BUDGET_MS = 240_000;

/** `log.dialogs` in the preview's script notes each one as "confirm: Delete this?". */
export const BROWSER_DIALOG_NOTE = 'The app uses the browser’s own pop-up (alert, confirm or prompt)';

export const DATA_NOT_PROTECTED_NOTE =
  "Not checked: Devr couldn't protect your app's data, so it didn't add or change anything.";

const STEPS_THAT_WRITE: ReadonlySet<QaStep['do']> = new Set([
  'fill',
  'fillForm',
  'submit',
  'click',
  'expectValidation',
]);

/** Checks that type, submit or click can leave records, accounts or settings behind in the app. */
export function checkWrites(check: QaCheck): boolean {
  return check.steps.some((step) => STEPS_THAT_WRITE.has(step.do));
}

function harnessNote(step: QaStep, error: unknown) {
  return `Not checked: the page didn't answer Devr's tester at “${describeStep(step)}” (${plainError(error)}).`;
}

type Outcome = { ok: true } | { ok: false; skip: boolean; expected: string; observed: string; note?: string };

const pass: Outcome = { ok: true };

function fail(step: QaStep, expected: string, observed: string): Outcome {
  return { ok: false, skip: Boolean(step.soft), expected, observed };
}

function skip(note: string): Outcome {
  return { ok: false, skip: true, expected: '', observed: '', note };
}

const asRecord = (value: unknown) => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});
const asStrings = (value: unknown) => (Array.isArray(value) ? value.map((item) => String(item)).slice(0, 10) : []);
const asNumber = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const quote = (value: string) => `“${value}”`;

/** One plain-language line per step, for the report and the fix request. */
export function describeStep(step: QaStep): string {
  switch (step.do) {
    case 'goto':
      return `Open ${step.path}`;
    case 'reload':
      return 'Reload the page';
    case 'click':
      return `Click ${quote(step.name.split('|')[0])}${step.near ? ` next to ${quote(step.near)}` : ''}`;
    case 'fill':
      return `Type ${quote(step.value)} into ${quote(step.label)}`;
    case 'fillForm':
      return `Fill in the form${step.value ? ` with ${quote(step.value)}` : ''}`;
    case 'submit':
      return 'Submit the form';
    case 'expectText':
      return step.absent ? `Check ${quote(step.text)} is gone` : `Check ${quote(step.text)} is shown`;
    case 'expectNotBlank':
      return 'Check the page shows something';
    case 'expectNoErrors':
      return 'Check for errors';
    case 'expectValidation':
      return 'Submit the form empty';
    case 'expectSavedOnServer':
      return 'Check it was saved by the server';
    case 'request':
      return `Call ${step.path}`;
    case 'viewport':
      return `Use a ${step.width}px wide screen`;
    case 'expectNoOverflow':
      return 'Check nothing spills off the side';
    case 'scheme':
      return `Switch to ${step.scheme} mode`;
    case 'expectReadable':
      return 'Check the text is readable';
    case 'expectEmptyStateInCode':
      return 'Look for empty-list messages';
  }

  return 'Check';
}

function substitute(step: QaStep, tokens: Record<string, string>): QaStep {
  const fill = (value: string) => value.replace(/\{(token2?|token)\}/g, (_match, key: string) => tokens[key] ?? key);
  const next = { ...step } as Record<string, unknown>;

  for (const key of ['name', 'near', 'value', 'text', 'label']) {
    if (typeof next[key] === 'string') {
      next[key] = fill(next[key] as string);
    }
  }

  return next as QaStep;
}

function isNotFound(error: unknown) {
  return error instanceof Error && /^NOT_FOUND\b/.test(error.message);
}

function plainError(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/^NOT_FOUND:\s*/, '').slice(0, 300);
}

/** Errors that mean the app is broken (crashes, server errors), not just missing pages. */
function seriousRequests(failed: string[]) {
  return failed.filter((line) => /returned 5\d\d|network error|Could not load/.test(line));
}

interface Context {
  driver: QaDriver;
  files: Record<string, string>;
  stepTimeoutMs: number;
  navTimeoutMs: number;
}

const isNavigation = (step: QaStep) => step.do === 'goto' || step.do === 'reload';

async function runStep(step: QaStep, context: Context, kind: QaKind): Promise<Outcome> {
  const { driver } = context;

  const timeout = Math.min(context.stepTimeoutMs, 14_000);

  // A read that met a page load (the app redirected) is asked again, once, on the new page.
  const command = async (cmd: QaCommand, args: QaArgs = {}) => {
    try {
      return await driver.send(cmd, args, timeout);
    } catch (error) {
      if (error instanceof QaPageChangedError) {
        return driver.send(cmd, args, timeout);
      }

      throw error;
    }
  };

  // Find-and-act steps: a missing target is skipped (optional), inconclusive (soft) or a failure.
  const act = async (cmd: QaCommand, args: QaArgs, expected: string): Promise<Outcome> => {
    try {
      await driver.send(cmd, args, timeout);
      return pass;
    } catch (error) {
      // The action loaded a new page (a form post, a redirect after saving): it happened.
      if (error instanceof QaPageChangedError) {
        return pass;
      }

      // No answer is the tester's problem, not the app's: reported as not checked by the caller.
      if (isHarnessError(error)) {
        throw error;
      }

      if (isNotFound(error) && step.optional) {
        return pass;
      }

      if (isNotFound(error) && step.soft) {
        return skip(`Couldn't find ${plainError(error).replace(/^no /, 'a ')} to check this.`);
      }

      return fail(step, expected, plainError(error));
    }
  };

  switch (step.do) {
    case 'goto':
      try {
        await driver.open(step.path);
        await command('ping', { settle: true, timeoutMs: 6000 });
      } catch (error) {
        if (isHarnessError(error)) {
          return skip(kind === 'load' ? harnessNote(step, error) : `The page ${step.path} didn't open in time.`);
        }

        return kind === 'load'
          ? fail(step, `${step.path} opens`, `It didn't open: ${plainError(error)}`)
          : skip(`The page ${step.path} didn't open in time.`);
      }

      return pass;

    case 'reload':
      // Done when the reloaded page's agent says it is ready; then wait for it to settle.
      try {
        await driver.reload();
        await command('ping', { settle: true, timeoutMs: 6000 });
      } catch (error) {
        return isHarnessError(error)
          ? skip(harnessNote(step, error))
          : fail(step, 'The page reloads', `It didn't reload: ${plainError(error)}`);
      }

      return pass;

    case 'click':
      return act(
        'click',
        { name: step.name, ...(step.near ? { near: step.near } : {}) },
        `A button or link named ${quote(step.name.split('|')[0])}`,
      );

    case 'fill':
      return act('fill', { label: step.label, value: step.value }, `A field labelled ${quote(step.label)}`);

    case 'fillForm':
      return act('fillForm', { value: step.value ?? 'Devr test' }, 'A form to fill in');

    case 'submit':
      return act('submit', {}, 'The form submits');

    case 'expectText': {
      const found = asRecord(
        await command('findText', { text: step.text, absent: Boolean(step.absent), timeoutMs: 5000 }),
      );

      if (Boolean(found.found) !== Boolean(step.absent)) {
        return pass;
      }

      const snapshot = asRecord(await command('snapshot').catch(() => ({})));
      const screen = String(snapshot.text ?? '').slice(0, 240);

      return step.absent
        ? fail(step, `${quote(step.text)} disappears`, `It is still on screen.`)
        : fail(
            step,
            `${quote(step.text)} appears on screen`,
            `It isn't there.${screen ? ` The screen shows: ${screen}` : ''}`,
          );
    }

    case 'expectNotBlank': {
      const snapshot = asRecord(await command('snapshot'));
      return snapshot.blank ? fail(step, 'The page shows the app', 'The page is empty') : pass;
    }

    case 'expectNoErrors': {
      const log = asRecord(await command('diagnostics'));
      const problems = [...asStrings(log.errors), ...asStrings(log.console), ...seriousRequests(asStrings(log.failed))];

      return problems.length > 0 ? fail(step, 'No errors', problems.slice(0, 3).join(' · ')) : pass;
    }

    case 'expectValidation':
      try {
        const result = asRecord(await command('validation'));

        const caught =
          asNumber(result.invalid) + asNumber(result.ariaInvalid) + asStrings(result.alerts).length > 0 ||
          Boolean(result.disabledSubmit);

        return caught
          ? pass
          : fail(step, 'An empty form shows what is missing', 'The empty form was accepted without any message');
      } catch (error) {
        return isNotFound(error) && step.soft
          ? skip("Couldn't find a form to try.")
          : fail(step, 'A form to try', plainError(error));
      }

    case 'expectSavedOnServer': {
      const log = asRecord(await command('diagnostics'));
      const writes = asStrings(log.writes);
      const storage = asStrings(log.storage);

      if (writes.length > 0) {
        return pass;
      }

      if (storage.length > 0) {
        return fail(
          step,
          "It is saved by the app's server, so it's kept on every device",
          `It was saved only in this browser (localStorage: ${storage.slice(0, 3).join(', ')})`,
        );
      }

      return step.soft
        ? skip("Couldn't see how the app saves.")
        : fail(step, 'A save request to the server', 'None was sent');
    }

    case 'request': {
      const result = asRecord(await command('request', { path: step.path, timeoutMs: 5000 }));
      const status = asNumber(result.status);
      const ok = step.status ? status === step.status : status >= 200 && status < 300;

      return ok
        ? pass
        : fail(
            step,
            `${step.path} answers ${step.status ?? 'OK'}`,
            status
              ? `It answered ${status}: ${String(result.body ?? '').slice(0, 160)}`
              : `No answer (${String(result.body ?? '')})`,
          );
    }

    case 'viewport':
      await driver.setViewport(step.width);
      return pass;

    case 'expectNoOverflow': {
      const layout = asRecord(await command('layout'));
      const width = asNumber(layout.scrollWidth);
      const viewport = asNumber(layout.viewportWidth);

      if (!viewport) {
        return skip("Couldn't measure the page.");
      }

      return width > viewport + 1
        ? fail(
            step,
            `The page fits ${viewport}px`,
            `The page is ${width}px wide, so people must scroll sideways${
              asStrings(layout.wide).length ? ` (${asStrings(layout.wide).slice(0, 2).join('; ')})` : ''
            }`,
          )
        : pass;
    }

    case 'scheme':
      await driver.setScheme(step.scheme);
      await command('scheme', { scheme: step.scheme });

      return pass;

    case 'expectReadable': {
      const result = asRecord(await command('contrast'));
      const low = Array.isArray(result.low) ? (result.low as { text?: unknown; ratio?: unknown }[]) : [];
      const count = asNumber(result.lowCount);

      return count >= 3
        ? fail(
            step,
            'Text stands out from its background',
            `${count} pieces of text are hard to read, e.g. ${low
              .slice(0, 3)
              .map((item) => `${quote(String(item.text ?? ''))} (contrast ${String(item.ratio ?? '?')}:1)`)
              .join(', ')}`,
          )
        : pass;
    }

    case 'expectEmptyStateInCode': {
      const code = sourceFiles(context.files)
        .map(([, content]) => content)
        .join('\n');

      return hasEmptyState(code)
        ? pass
        : fail(step, 'Lists show a helpful message when empty', 'No empty-list message found in the screens');
    }
  }

  return pass;
}

function makeTokens(random: () => number) {
  const token = `Devr test ${Math.floor(10_000 + random() * 89_999)}`;
  return { token, token2: `${token} edited` };
}

async function readLog(driver: QaDriver) {
  try {
    const log = asRecord(await driver.send('diagnostics', {}, 4000));
    return {
      errors: asStrings(log.errors),
      console: asStrings(log.console),
      failed: asStrings(log.failed),
      dialogs: asStrings(log.dialogs),
    };
  } catch {
    return { errors: [], console: [], failed: [], dialogs: [] };
  }
}

async function evidenceLog(driver: QaDriver) {
  const log = await readLog(driver);
  return { consoleErrors: [...log.errors, ...log.console].slice(0, 5), failedRequests: log.failed.slice(0, 5) };
}

async function runCheck(
  check: QaCheck,
  context: Context,
  random: () => number,
  writesBlocked: string | undefined,
  stop: { stopped: boolean },
): Promise<QaCheckResult> {
  const base = { id: check.id, title: check.title, kind: check.kind, ...(check.goal ? { goal: check.goal } : {}) };

  // A brief goal the app doesn't have yet is a failure, never "not checked".
  if (check.missing) {
    return { ...base, status: 'failed', missing: true, note: missingNote(check.goal ?? check.title) };
  }

  if (check.steps.length === 0) {
    return { ...base, status: 'skipped', note: 'Not checked automatically yet.' };
  }

  if (writesBlocked && checkWrites(check)) {
    return { ...base, status: 'skipped', note: writesBlocked };
  }

  const { driver } = context;
  const tokens = makeTokens(random);

  // Every check starts the same way: desktop width, light mode, a clean error log.
  await driver.setViewport(DESKTOP_WIDTH);
  await driver.setScheme('light');
  await driver.send('diagnostics', { reset: true }, 4000).catch(() => undefined);

  for (const raw of check.steps) {
    // A check that ran out of time stops here instead of acting on the page in the background.
    if (stop.stopped) {
      return { ...base, status: 'skipped', note: 'This check took too long.' };
    }

    const step = substitute(raw, tokens);

    let outcome: Outcome;

    try {
      outcome = await withTimeout(
        runStep(step, context, check.kind),
        isNavigation(step) ? Math.max(context.navTimeoutMs, context.stepTimeoutMs) : context.stepTimeoutMs,
        describeStep(step),
      );
    } catch (error) {
      if (isHarnessError(error)) {
        outcome = skip(harnessNote(step, error));
      } else {
        outcome = step.soft
          ? skip(`It took too long: ${plainError(error)}`)
          : fail(step, 'The step finishes', plainError(error));
      }
    }

    if (!outcome.ok) {
      if (outcome.skip) {
        return { ...base, status: 'skipped', note: outcome.note ?? `${describeStep(step)}: ${outcome.observed}` };
      }

      return {
        ...base,
        status: 'failed',
        note: outcome.observed,
        evidence: {
          step: describeStep(step),
          expected: outcome.expected,
          observed: outcome.observed,
          ...(await evidenceLog(driver)),
        },
      };
    }
  }

  // An uncaught error anywhere during the check fails it, even when no step looked for errors.
  const log = await readLog(driver);

  if (log.errors.length > 0) {
    return {
      ...base,
      status: 'failed',
      note: `The app hit an error: ${log.errors[0]}`,
      evidence: {
        step: describeStep(check.steps[check.steps.length - 1]),
        expected: 'No errors while doing this',
        observed: log.errors[0],
        consoleErrors: [...log.errors, ...log.console].slice(0, 5),
        failedRequests: log.failed.slice(0, 5),
      },
    };
  }

  // The browser's own alert/confirm/prompt: it worked, but people must never see one.
  if (log.dialogs.length > 0) {
    return {
      ...base,
      status: 'failed',
      note: BROWSER_DIALOG_NOTE,
      evidence: {
        step: describeStep(check.steps[check.steps.length - 1]),
        expected: 'Messages and questions appear in the app’s own dialogs or toasts',
        observed: `${BROWSER_DIALOG_NOTE} (${log.dialogs.slice(0, 3).join(' · ')})`,
        consoleErrors: [],
        failedRequests: [],
      },
    };
  }

  return { ...base, status: 'passed' };
}

/** Puts the person's browser storage back; a page that stopped answering is opened again first. */
async function restoreStorage(driver: QaDriver, navTimeoutMs: number) {
  try {
    await driver.send('storage', { op: 'restore' }, 5000);
    return;
  } catch (error) {
    if (!isHarnessError(error)) {
      return;
    }
  }

  try {
    await withTimeout(driver.open('/'), navTimeoutMs, 'Open the app');
    await driver.send('storage', { op: 'restore' }, 5000);
  } catch {
    // The copy stays in the page's storage; the next run's "save" puts it back first.
  }
}

export async function runQaPlan(plan: QaPlan, driver: QaDriver, options: QaRunOptions): Promise<QaReport> {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const startedAt = now();
  const budget = options.budgetMs ?? RUN_BUDGET_MS;
  const checks = options.only ? plan.checks.filter((check) => options.only!.includes(check.id)) : plan.checks;
  const stepTimeoutMs = options.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  const navTimeoutMs = options.navTimeoutMs ?? NAV_STEP_TIMEOUT_MS;
  const context: Context = { driver, files: options.files, stepTimeoutMs, navTimeoutMs };
  const results: QaCheckResult[] = [];

  let timedOut = false;
  let writesBlocked = options.writesBlocked;
  let storageSaved = false;

  // The frame shares browser storage with the person's preview: keep a copy to put back.
  if (!writesBlocked && !options.signal?.aborted && checks.some(checkWrites)) {
    try {
      await withTimeout(driver.open('/'), navTimeoutMs, 'Open the app');
      await driver.send('storage', { op: 'save' }, 5000);
      storageSaved = true;
    } catch {
      writesBlocked = DATA_NOT_PROTECTED_NOTE;
    }
  }

  try {
    for (const [index, check] of checks.entries()) {
      if (options.signal?.aborted) {
        break;
      }

      options.onProgress?.({ done: index, total: checks.length, title: check.title });

      if (now() - startedAt > budget && !check.missing) {
        timedOut = true;
        results.push({
          id: check.id,
          title: check.title,
          kind: check.kind,
          ...(check.goal ? { goal: check.goal } : {}),
          status: 'skipped',
          note: 'Not checked: ran out of time.',
        });
        continue;
      }

      const stop = { stopped: false };

      try {
        results.push(
          await withTimeout(
            runCheck(check, context, random, writesBlocked, stop),
            options.checkTimeoutMs ?? CHECK_TIMEOUT_MS,
            check.title,
          ),
        );
      } catch (error) {
        stop.stopped = true;
        results.push({
          id: check.id,
          title: check.title,
          kind: check.kind,
          ...(check.goal ? { goal: check.goal } : {}),
          status: 'skipped',
          note: `This check took too long (${plainError(error)}).`,
        });
      }
    }
  } finally {
    if (storageSaved) {
      await restoreStorage(driver, navTimeoutMs);
    }
  }

  options.onProgress?.({ done: checks.length, total: checks.length, title: '' });

  return {
    results,
    scope: options.scope ?? (options.only ? 'recheck' : 'full'),
    planSource: plan.source,
    startedAt,
    finishedAt: now(),
    timedOut,
  };
}
