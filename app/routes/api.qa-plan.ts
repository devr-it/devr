import type { ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { askingMember, askOneShot, failureText, readInput } from '~/lib/.server/chat/one-shot';
import { buildQaPlanPrompt, QA_PLAN_SYSTEM } from '~/lib/.server/llm/prompts/qa-prompts';
import { parseModelQaPlan } from '~/lib/team/qa-plan';
import { createScopedLogger } from '~/utils/logger';

/*
 * Check plan for the automatic app test. A small fast model reads the brief
 * and the UI source and lists concrete steps using the app's real labels.
 * On any failure the answer is `checks: null` and the browser builds a plan
 * from the brief and file list itself. Refusals keep their 402.
 */

const log = createScopedLogger('qa-plan');

const input = z.object({
  brief: z.string().max(20_000).default(''),
  files: z.string().max(40_000),
  model: z.string().max(200),
  provider: z.object({ name: z.string().max(100) }),
});

export async function action({ context, request }: ActionFunctionArgs) {
  const ask = await readInput(request, input, 96 * 1024);

  if (!ask) {
    return Response.json({ checks: null }, { status: 400 });
  }

  const { brief, files, model, provider } = ask;

  const outcome = await askOneShot({
    request,
    ...askingMember(context),
    routeTask: 'test-summary',
    usageTask: 'qa-plan',
    picked: { model, provider: provider.name },
    emptyAnswer: { checks: null },
    question: {
      system: QA_PLAN_SYSTEM,
      user: buildQaPlanPrompt({ brief, files }),
      maxOutputTokens: 2500,
      timeoutMs: 25_000,
    },
  });

  if (outcome.status === 'refused') {
    return outcome.response;
  }

  if (outcome.status === 'failed') {
    log.warn('Check plan not written', failureText(outcome.error));
  }

  return Response.json({ checks: outcome.status === 'answered' ? parseModelQaPlan(outcome.text) : null });
}
