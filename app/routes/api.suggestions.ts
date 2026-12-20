import type { ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { askingMember, askOneShot, failureText, readInput } from '~/lib/.server/chat/one-shot';
import {
  buildSuggestionsPrompt,
  compactReply,
  parseSuggestions,
  SUGGESTIONS_SYSTEM,
} from '~/lib/.server/llm/prompts/team-prompts';
import { createScopedLogger } from '~/utils/logger';

/*
 * Next-step chips under a finished reply. A small fast model proposes a few
 * follow-ups; when anything goes wrong the composer simply shows none.
 * A refusal over keys, limits or allowance comes back as its 402.
 */

const log = createScopedLogger('next-steps');

const NONE = { suggestions: [] };

const input = z.object({
  request: z.string().max(8000),
  reply: z.string().max(200_000),
  files: z.array(z.string().max(300)).max(400).default([]),
  model: z.string().min(1).max(256),
  provider: z.object({ name: z.string().min(1).max(128) }).loose(),
});

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }

  const turn = await readInput(request, input, 512 * 1024);

  if (!turn) {
    return Response.json(NONE, { status: 400 });
  }

  const outcome = await askOneShot({
    request,
    ...askingMember(context),
    routeTask: 'suggest',
    usageTask: 'suggest',
    picked: { model: turn.model, provider: turn.provider.name },
    emptyAnswer: NONE,
    question: {
      system: SUGGESTIONS_SYSTEM,
      user: buildSuggestionsPrompt({
        request: turn.request.slice(0, 4000),
        reply: compactReply(turn.reply),
        files: turn.files,
      }),
      maxOutputTokens: 600,
      temperature: 0.4,
      timeoutMs: 20_000,
    },
  });

  switch (outcome.status) {
    case 'refused':
      return outcome.response;
    case 'answered':
      return Response.json({ suggestions: parseSuggestions(outcome.text) });
    case 'failed':
      log.warn('No next steps this time', failureText(outcome.error));
      return Response.json(NONE);
    default:
      return Response.json(NONE);
  }
}
