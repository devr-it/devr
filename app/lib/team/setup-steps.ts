/*
 * First-run setup steps, in order. Kept apart from the page so the rules can
 * be tested: which step a visit shows, and where Back, Continue and Skip go.
 */

export const SETUP_STEPS = [
  { id: 'account', label: 'Your account' },
  { id: 'ai', label: 'AI model' },
  { id: 'hosting', label: 'Where apps go' },
  { id: 'connections', label: 'Connections' },
  { id: 'done', label: 'Done' },
] as const;

export type SetupStepId = (typeof SETUP_STEPS)[number]['id'];

/** Steps that can be skipped (everything after the AI key is optional). */
export const OPTIONAL_STEPS: SetupStepId[] = ['hosting', 'connections'];

/** Steps a Devr Cloud server skips: it runs AI, hosting and connections on the platform's own accounts. */
export const PLATFORM_RUN_STEPS: readonly SetupStepId[] = ['ai', 'hosting', 'connections'];

/** The steps a server shows. */
export function setupSteps(platformRuns: boolean): ReadonlyArray<(typeof SETUP_STEPS)[number]> {
  return platformRuns ? SETUP_STEPS.filter((step) => !PLATFORM_RUN_STEPS.includes(step.id)) : SETUP_STEPS;
}

/** Workspace keys set up on the "Where apps go" step, so the Connections step doesn't ask again. */
export const HOSTING_SERVICE_IDS = ['github', 'railway'];

export function isSetupStep(value: unknown): value is SetupStepId {
  return typeof value === 'string' && SETUP_STEPS.some((step) => step.id === value);
}

/**
 * The step to show. No admin yet: always the account. Afterwards the account
 * step is closed; a requested later step is honoured, otherwise the AI step
 * until a key exists, then Done.
 */
export function resolveSetupStep(
  requested: string | null | undefined,
  status: { hasAdmin: boolean; hasAiKey: boolean },
): SetupStepId {
  if (!status.hasAdmin) {
    return 'account';
  }

  if (isSetupStep(requested) && requested !== 'account') {
    return requested;
  }

  return status.hasAiKey ? 'done' : 'ai';
}

export function nextStep(step: SetupStepId): SetupStepId {
  const index = SETUP_STEPS.findIndex((item) => item.id === step);

  return SETUP_STEPS[Math.min(index + 1, SETUP_STEPS.length - 1)].id;
}

export function previousStep(step: SetupStepId): SetupStepId {
  const index = SETUP_STEPS.findIndex((item) => item.id === step);

  // Never back to "Your account": it is closed once the admin exists.
  return SETUP_STEPS[Math.max(index - 1, 1)].id;
}
