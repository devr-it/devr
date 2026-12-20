import { z } from 'zod';

export const PLAN_LIMITS = Object.freeze({
  goal: 800,
  steps: 10,
  step: 320,
  criteria: 12,
  id: 64,
  description: 600,
});
export const MAX_CRITERIA = PLAN_LIMITS.criteria;

// Bound the original input before trimming. Keep IDs case-sensitive for exact reporting.
export const boundedText = (max: number) => z.string().min(1).max(max).trim().min(1);
export const criterionId = boundedText(PLAN_LIMITS.id);

const criterion = z.object({ id: criterionId, description: boundedText(PLAN_LIMITS.description) });

export const agentPlanSchema = z
  .object({
    goal: boundedText(PLAN_LIMITS.goal),
    steps: z.array(boundedText(PLAN_LIMITS.step)).min(1).max(PLAN_LIMITS.steps),
    criteria: z.array(criterion).min(1).max(MAX_CRITERIA),
    requiresPreview: z.boolean(),
  })
  .superRefine(({ steps, criteria }, context) => {
    const ids = new Set<string>();

    for (const [index, { id }] of criteria.entries()) {
      if (ids.has(id)) {
        context.addIssue({ code: 'custom', path: ['criteria', index, 'id'], message: 'Criterion IDs must be unique.' });
      }

      ids.add(id);
    }

    const seen = new Set<string>();

    for (const [index, step] of steps.entries()) {
      const key = step.replace(/\s+/g, ' ');

      if (seen.has(key)) {
        context.addIssue({ code: 'custom', path: ['steps', index], message: 'Each step must describe distinct work.' });
      }

      seen.add(key);
    }
  });

export type AgentPlan = z.infer<typeof agentPlanSchema>;
