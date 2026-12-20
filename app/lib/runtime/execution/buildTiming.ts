/*
 * Browser side of the build timing: how long each project tool takes, and how
 * long the browser sits between a tool result and the next model request.
 * Console lines start with "[timing]"; numbers and tool names only.
 */

let lastToolFinishedAt: number | undefined;
let streamEndedAt: number | undefined;
let requestSentAt: number | undefined;
let firstToolStartedAt: number | undefined;

const running = new Map<string, { name: string; startedAt: number; detail: string }>();

function log(line: string) {
  console.info(`[timing] ${line}`);
}

export const buildTiming = {
  /** The chat sends a model request (the person's message or an automatic one). */
  requestSent() {
    const now = performance.now();
    const idle = lastToolFinishedAt !== undefined ? Math.round(now - lastToolFinishedAt) : -1;
    const sinceStream = streamEndedAt !== undefined ? Math.round(now - streamEndedAt) : -1;
    log(`request-sent idle-after-tools=${idle}ms since-stream-end=${sinceStream}ms`);
    requestSentAt = now;
    lastToolFinishedAt = undefined;
    streamEndedAt = undefined;
    firstToolStartedAt = undefined;
  },

  /** The model response stream ended (the step's tool calls are now known). */
  streamEnded() {
    const now = performance.now();
    streamEndedAt = now;

    if (requestSentAt !== undefined) {
      log(`stream-ended request=${Math.round(now - requestSentAt)}ms`);
    }
  },

  toolStarted(toolCallId: string, name: string, detail = '') {
    const now = performance.now();
    running.set(toolCallId, { name, startedAt: now, detail });

    if (firstToolStartedAt === undefined && streamEndedAt !== undefined) {
      firstToolStartedAt = now;
      log(`tool-dispatch delay=${Math.round(now - streamEndedAt)}ms`);
    }
  },

  toolFinished(toolCallId: string, ok: boolean, result?: Record<string, unknown>) {
    const entry = running.get(toolCallId);

    if (!entry) {
      return;
    }

    running.delete(toolCallId);

    const now = performance.now();
    lastToolFinishedAt = now;

    const status =
      result && typeof result.status === 'string'
        ? ` status=${result.status}${typeof result.exitCode === 'number' ? ` exit=${result.exitCode}` : ''}${result.previewReady === true ? ' preview=ready' : ''}`
        : '';
    log(
      `tool name=${entry.name}${entry.detail ? ` ${entry.detail}` : ''} ms=${Math.round(now - entry.startedAt)} ok=${ok}${status}`,
    );
  },

  /** A named phase outside the model loop (QA plan, QA run, auto-fix). */
  phase(name: string, ms: number, detail = '') {
    log(`phase name=${name} ms=${Math.round(ms)}${detail ? ` ${detail}` : ''}`);
  },
};
