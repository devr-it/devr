/*
 * How long and how far one chat request may run.
 */

/** Agent requests never take more model steps than this, whatever the person's step setting. */
export const AGENT_STEP_CEILING = 12;

/** Model steps for one request: one by default, the person's setting otherwise, capped for the agent loop. */
export function stepLimit(agentLoopEnabled: boolean, requestedSteps: number | undefined): number {
  if (agentLoopEnabled) {
    return Math.min(requestedSteps ?? AGENT_STEP_CEILING, AGENT_STEP_CEILING);
  }

  return requestedSteps ?? 1;
}

export type RequestTimeout = { chunkMs: number } | { stepMs: number; totalMs: number };

/**
 * A request that is recovering an agent loop gets generous per-step and total
 * limits (each model attempt also has its own deadlines); an ordinary request
 * fails when the provider goes silent between chunks.
 */
export function requestTimeout(recoveringAgent: boolean): RequestTimeout {
  return recoveringAgent ? { stepMs: 660_000, totalMs: 900_000 } : { chunkMs: 45_000 };
}

/** The line shown in the chat while a failed step is retried. */
export function retryNotice(reason: 'tool-call' | 'provider'): string {
  return reason === 'tool-call'
    ? 'The model skipped an action it had to take. Trying this step again; everything done so far is safe.'
    : 'The AI provider went quiet. Trying this step again; everything done so far is safe.';
}
