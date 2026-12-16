import type { QaView } from '~/lib/stores/qa';
import { MAX_AUTO_FIXES, type AutoFixState } from '~/lib/team/auto-fix';
import type { QaPlan } from '~/lib/team/qa-plan';
import {
  decideQaNext,
  mergeQaReports,
  qaCounts,
  qaFinalSummary,
  qaFixAlert,
  qaFixMessage,
  type QaPhase,
} from '~/lib/team/qa-report';
import type { QaReport, QaRunOptions } from '~/lib/team/qa-runner';
import type { ActionAlert } from '~/types/actions';

/*
 * One QA cycle per request: after the build turn, plan and run every check;
 * when something fails, send the evidence as an automatic fix (no approval,
 * sharing the auto-fix budget); after the fix turn, re-run only what failed;
 * once those pass, run everything once more. Stops on success, when the fix
 * budget is spent, when the same failures keep coming back, or when the
 * person sends a message of their own.
 */

export const QA_SETTLE_MS = 3000;

export interface QaCycleDeps {
  /** The app's preview address once it is serving, or null when it never started. */
  previewUrl(signal: AbortSignal): Promise<string | null>;
  files(): Record<string, string>;
  buildPlan(signal: AbortSignal): Promise<QaPlan>;
  run(plan: QaPlan, baseUrl: string, options: QaRunOptions): Promise<QaReport>;

  /** Build mode, and the person may change this project. */
  canRun(): boolean;

  /** The chat is answering, or an error alert is already being fixed. */
  busy(): boolean;
  autoFix(): AutoFixState;
  sendFix(alert: ActionAlert, message: (attempt: number, state: AutoFixState) => string): void;
  setView(view: QaView): void;
  setActive(active: boolean): void;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

interface Cycle {
  plan: QaPlan;
  phase: QaPhase;
  failedIds: string[];
  lastFull: QaReport | null;
  everFailed: Set<string>;
  rounds: number;
}

export class QaCycleController {
  #cycle: Cycle | null = null;
  #fixPending = false;
  #run: AbortController | null = null;

  constructor(private readonly _deps: QaCycleDeps) {}

  get fixPending() {
    return this.#fixPending;
  }

  /** The person sent their own message: drop the cycle and start fresh after their build. */
  userMessage() {
    this.#abort();
    this.#cycle = null;
    this.#fixPending = false;
    this._deps.setView({ status: 'idle' });
  }

  /** A new answer started streaming: a running check is now out of date. */
  turnStarted() {
    this.#abort();
  }

  /** A turn finished. `changed` says whether it touched the project's files. */
  async afterTurn(changed: boolean): Promise<void> {
    if (!this._deps.canRun() || (!changed && !this.#fixPending)) {
      return;
    }

    this.#abort();

    const controller = new AbortController();
    this.#run = controller;

    const { signal } = controller;

    try {
      await this._deps.sleep(QA_SETTLE_MS, signal);

      const baseUrl = await this._deps.previewUrl(signal);

      // A new turn, or an error the regular auto-fix is already handling, comes first.
      if (signal.aborted || this._deps.busy()) {
        return;
      }

      const continuing = this.#fixPending && this.#cycle !== null;
      this.#fixPending = false;

      if (!continuing) {
        this.#cycle = null;
      }

      if (!baseUrl) {
        this._deps.setView({
          status: 'unavailable',
          reason: "The app's preview didn't start, so Devr couldn't test it.",
        });
        return;
      }

      this._deps.setActive(true);
      await this.#runCycle(baseUrl, signal);
    } catch (error) {
      if (!signal.aborted) {
        this._deps.setView({
          status: 'unavailable',
          reason: `Devr couldn't finish testing the app (${error instanceof Error ? error.message : String(error)}).`,
        });
      }
    } finally {
      if (this.#run === controller) {
        this.#run = null;
        this._deps.setActive(false);
      }
    }
  }

  async #runCycle(baseUrl: string, signal: AbortSignal) {
    if (!this.#cycle) {
      this._deps.setView({ status: 'planning' });

      const plan = await this._deps.buildPlan(signal);

      if (signal.aborted) {
        return;
      }

      this.#cycle = { plan, phase: 'full', failedIds: [], lastFull: null, everFailed: new Set(), rounds: 0 };
    }

    const cycle = this.#cycle;

    /*
     * Goals that were missing were judged from the code before the build
     * carried on: plan again from the new code and check everything.
     */
    if (cycle.phase === 'recheck' && cycle.plan.checks.some((check) => check.missing)) {
      this._deps.setView({ status: 'planning' });

      const plan = await this._deps.buildPlan(signal);

      if (signal.aborted) {
        return;
      }

      cycle.plan = plan;
      cycle.phase = 'full';
      cycle.failedIds = [];
    }

    // At most: the run, plus one final full pass after a successful re-check.
    for (let pass = 0; pass < 2; pass++) {
      const recheck = cycle.phase === 'recheck';

      const raw = await this._deps.run(cycle.plan, baseUrl, {
        files: this._deps.files(),
        only: recheck ? cycle.failedIds : undefined,
        scope: recheck ? 'recheck' : 'full',
        signal,
        onProgress: ({ done, total, title }) => this._deps.setView({ status: 'running', done, total, title, recheck }),
      });

      if (signal.aborted) {
        return;
      }

      const report = mergeQaReports(cycle.lastFull, raw);
      cycle.lastFull = report;

      const { failed } = qaCounts(report);
      failed.forEach((result) => cycle.everFailed.add(result.id));

      const state = this._deps.autoFix();

      const decision = decideQaNext({
        phase: cycle.phase,
        report,
        attemptsUsed: state.attempts,
        canFix: this._deps.canRun(),
        signatures: state.signatures,
      });

      if (decision.action === 'final-pass') {
        cycle.phase = 'final';
        continue;
      }

      if (decision.action === 'fix') {
        cycle.phase = 'recheck';
        cycle.failedIds = failed.map((result) => result.id);
        cycle.rounds++;
        this.#fixPending = true;
        this._deps.setView({ status: 'fixing', report, round: state.attempts + 1, max: MAX_AUTO_FIXES });
        this._deps.sendFix(qaFixAlert(report), (attempt, next) => qaFixMessage(report, attempt, next));

        return;
      }

      const fixed = report.results
        .filter((result) => result.status === 'passed' && cycle.everFailed.has(result.id))
        .map((result) => result.title);

      this._deps.setView({
        status: 'done',
        report,
        outcome: decision.outcome,
        summary: qaFinalSummary({ report, outcome: decision.outcome, fixed, rounds: cycle.rounds }),
      });
      this.#cycle = null;

      return;
    }
  }

  #abort() {
    if (this.#run) {
      this.#run.abort();
      this.#run = null;
      this._deps.setActive(false);
    }
  }

  dispose() {
    this.#abort();
  }
}
