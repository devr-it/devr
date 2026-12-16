import { createScopedLogger } from '~/utils/logger';

/*
 * Build timing: where the time of a build goes, one log line per model step
 * and one per request. Numbers and tool names only, never the person's words
 * or file contents.
 *
 *   [timing] step  req=… n=… ttft=…ms gen=…ms out=… reasoning=… tools=…
 *   [timing] request req=… setup=…ms total=…ms steps=…
 */

const logger = createScopedLogger('timing');

interface StepUsage {
  outputTokens?: number;
  outputTokenDetails?: { reasoningTokens?: number };
  inputTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number };
}

export function createStepTimer(label: string) {
  const id = Math.random().toString(36).slice(2, 8);

  let stepStartedAt: number | undefined;
  let firstTokenAt: number | undefined;
  let steps = 0;

  return {
    id,

    /** A step's request goes to the model. */
    stepStarted() {
      stepStartedAt = performance.now();
      firstTokenAt = undefined;
    },

    /** Any streamed output (text, thinking or tool input). */
    chunk() {
      if (stepStartedAt !== undefined && firstTokenAt === undefined) {
        firstTokenAt = performance.now();
      }
    },

    stepEnded(event: { usage?: StepUsage; toolCalls?: Array<{ toolName: string }>; finishReason?: string }) {
      const now = performance.now();
      const started = stepStartedAt ?? now;
      const first = firstTokenAt ?? now;
      const usage = event.usage ?? {};
      const out = usage.outputTokens ?? 0;
      const reasoning = usage.outputTokenDetails?.reasoningTokens ?? 0;
      const gen = Math.max(1, now - first);
      const tools = (event.toolCalls ?? []).map((call) => call.toolName).join(',') || '-';

      steps++;
      logger.info(
        `[timing] step req=${id} ${label} n=${steps} ttft=${Math.round(first - started)}ms gen=${Math.round(gen)}ms out=${out} reasoning=${reasoning} tps=${Math.round((out / gen) * 1000)} input=${usage.inputTokens ?? 0} cached=${usage.inputTokenDetails?.cacheReadTokens ?? 0} tools=${tools} finish=${event.finishReason ?? '?'}`,
      );
      stepStartedAt = undefined;
    },

    get steps() {
      return steps;
    },
  };
}

/** Times the parts of a request before the first model call. */
export function createRequestTimer() {
  const startedAt = performance.now();
  const parts: string[] = [];

  let last = startedAt;

  return {
    mark(name: string) {
      const now = performance.now();
      parts.push(`${name}=${Math.round(now - last)}`);
      last = now;
    },
    setupDone(id: string, task: string) {
      logger.info(
        `[timing] setup req=${id} task=${task} total=${Math.round(performance.now() - startedAt)}ms ${parts.join(' ')}`,
      );
    },
    finished(id: string, steps: number) {
      logger.info(`[timing] request req=${id} steps=${steps} total=${Math.round(performance.now() - startedAt)}ms`);
    },
  };
}

export type StepTimer = ReturnType<typeof createStepTimer>;
