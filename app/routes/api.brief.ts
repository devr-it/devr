import type { ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { askingMember, askOneShot, failureText, readInput } from '~/lib/.server/chat/one-shot';
import { BRIEF_SYSTEM, buildBriefPrompt } from '~/lib/.server/llm/prompts/team-prompts';
import { briefMarkdown, parseBrief } from '~/lib/team/brief';
import { nowPrompt } from '~/lib/team/now';
import { createScopedLogger } from '~/utils/logger';

/*
 * Turns the first, rough request of a new project into a product brief
 * (screens, data, roles, flows, checks). Without one the build still goes
 * ahead, so every failure answers `brief: null`; a refusal over keys, limits
 * or the edition's allowance keeps its 402 so the page can say why.
 */

const log = createScopedLogger('brief');

const input = z.object({
  request: z.string().min(1).max(20_000),
  model: z.string().max(200),
  provider: z.object({ name: z.string().max(100) }),
  timeZone: z.string().max(64).optional(),
});

const noBrief = (status = 200) => Response.json({ brief: null }, { status });

export async function action({ context, request }: ActionFunctionArgs) {
  const ask = await readInput(request, input, 64 * 1024);

  if (!ask) {
    return noBrief(400);
  }

  const outcome = await askOneShot({
    request,
    ...askingMember(context),
    routeTask: 'brief',
    usageTask: 'brief',
    picked: { model: ask.model, provider: ask.provider.name },
    emptyAnswer: { brief: null },
    question: {
      system: BRIEF_SYSTEM,
      user: buildBriefPrompt(ask.request, nowPrompt(ask.timeZone)),
      maxOutputTokens: 1800,
      timeoutMs: 25_000,
    },
  });

  if (outcome.status === 'refused') {
    return outcome.response;
  }

  if (outcome.status === 'failed') {
    log.warn('Brief not written', failureText(outcome.error));
  }

  if (outcome.status !== 'answered') {
    return noBrief();
  }

  const brief = parseBrief(outcome.text);

  // The stack is sent as data as well, so the starter template can follow it.
  return Response.json({
    brief: brief && { title: brief.title, markdown: briefMarkdown(brief), stack: brief.stack },
  });
}
