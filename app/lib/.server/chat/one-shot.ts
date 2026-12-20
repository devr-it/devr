import { generateText, type UserContent } from 'ai';
import type { ActionFunctionArgs } from 'react-router';
import type { z } from 'zod';
import { ApiError } from '~/lib/.server/api/errors';
import { readJsonBody } from '~/lib/.server/api/read-body';
import { prepareSideCall, sideCallRefusal, usageOfFailure } from '~/lib/.server/chat/ai-access';
import type { RouteTask } from '~/lib/.server/llm/inference/routing';
import { isKnownProvider, languageModel } from '~/lib/.server/models';
import type { TeamUser } from '~/lib/.server/team/auth';
import { getTeamEnv, isTeamModeConfigured, type TeamEnv } from '~/lib/.server/team/sql';
import { getProviderSettingsFromCookie } from '~/lib/api/cookies';

/*
 * The shared path for routes that ask a model one question outside the chat
 * (briefs, check plans, next-step chips, Hub drafts): settle whose keys and
 * limits apply (ai-access.ts), pick the model, ask, then record the usage.
 * Routes keep only their own input checks and answer shapes.
 */

/**
 * Who is asking and under which environment: the signed-in member when team
 * mode is on, otherwise nobody (solo, cookie keys).
 */
export function askingMember(context: ActionFunctionArgs['context']) {
  const teamEnv = getTeamEnv(context);
  const member = isTeamModeConfigured(teamEnv) ? context.teamUser : undefined;
  const env: unknown = context.cloudflare?.env;

  return { teamEnv, teamUser: member ?? undefined, env };
}

/** The request's JSON body checked against `shape`, or null when it is missing, too big or wrong. */
export async function readInput<T extends z.ZodType>(request: Request, shape: T, maxBytes: number) {
  const body = await readJsonBody(request, { maxBytes }).catch(() => undefined);
  const checked = shape.safeParse(body);

  return checked.success ? checked.data : null;
}

export interface OneShotQuestion {
  system: string;

  /** The new user turn: plain text, or text with attached images and PDFs. */
  user: string | UserContent;

  /** Earlier turns of the same conversation, oldest first. */
  earlier?: { role: 'user' | 'assistant'; content: string }[];
  maxOutputTokens: number;
  temperature?: number;
  timeoutMs: number;
}

interface OneShotSetup {
  request: Request;
  teamEnv: TeamEnv;
  teamUser: TeamUser | undefined;

  /** Server environment handed to routing and the model client. */
  env: unknown;
  routeTask: RouteTask;
  usageTask: string;
  picked: { model: string; provider: string };

  /** What the route normally answers with when nothing comes back; a refusal adds its reason to it. */
  emptyAnswer?: Record<string, unknown>;
}

/*
 * Where a one-shot call stands once cleared:
 *   refused      keys, limits or allowance said no; answer with `response` as is
 *   unavailable  routing ended on a service this build does not know
 *   ready        `ask` runs the model, records usage (also a failure's, when known) and throws on failure
 */
export type OneShotLine =
  | { status: 'refused'; response: Response }
  | { status: 'unavailable' }
  | { status: 'ready'; ask(question: OneShotQuestion): Promise<string> };

/**
 * Clears a one-shot call before any expensive work (reading uploads,
 * fetching sites), so a refusal costs nothing.
 */
export async function openOneShot(setup: OneShotSetup): Promise<OneShotLine> {
  const cookieHeader = setup.request.headers.get('Cookie');

  const access = await prepareSideCall({
    teamEnv: setup.teamEnv,
    teamUser: setup.teamUser,
    env: setup.env,
    cookieHeader,
    routeTask: setup.routeTask,
    usageTask: setup.usageTask,
    picked: setup.picked,
  });

  if (access instanceof ApiError) {
    return { status: 'refused', response: sideCallRefusal(access, setup.emptyAnswer) };
  }

  const service = access.provider;

  if (!isKnownProvider(service)) {
    return { status: 'unavailable' };
  }

  return {
    status: 'ready',
    async ask(question) {
      const call = generateText({
        model: languageModel(service, access.model, {
          serverEnv: setup.env as never,
          apiKeys: access.apiKeys,
          providerSettings: getProviderSettingsFromCookie(cookieHeader),
        }),
        system: question.system,
        messages: [...(question.earlier ?? []), { role: 'user' as const, content: question.user }],
        maxOutputTokens: question.maxOutputTokens,
        temperature: question.temperature,
        abortSignal: AbortSignal.timeout(question.timeoutMs),
      });

      const reply = await call.catch(async (error: unknown) => {
        await access.record(usageOfFailure(error));
        throw error;
      });

      await access.record(reply.usage);

      return reply.text;
    },
  };
}

export type OneShotResult =
  | Exclude<OneShotLine, { status: 'ready' }>
  | { status: 'answered'; text: string }
  | { status: 'failed'; error: unknown };

/** Clears and asks in one go, for routes with nothing to prepare in between. */
export async function askOneShot(setup: OneShotSetup & { question: OneShotQuestion }): Promise<OneShotResult> {
  const line = await openOneShot(setup);

  if (line.status !== 'ready') {
    return line;
  }

  try {
    return { status: 'answered', text: await line.ask(setup.question) };
  } catch (error) {
    return { status: 'failed', error };
  }
}

/** A failure's message for the log, without dumping whole error objects. */
export const failureText = (error: unknown) => (error instanceof Error ? error.message : error);
