import type { ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { askOneShot, failureText, readInput } from '~/lib/.server/chat/one-shot';
import { getTeamEnv, isTeamModeConfigured } from '~/lib/.server/team/sql';
import { DEFAULT_TOKENS, designTokensSchema, FONT_CHOICES, type DesignTokens } from '~/lib/team/library';
import { createScopedLogger } from '~/utils/logger';

/*
 * POST /api/hub/generate: a first draft of a Hub skill or design system from
 * a sentence ("dark fintech with emerald", "how we handle API errors").
 * Only drafts: the editor shows it and nothing is stored here. Members only;
 * keys, limits, allowance and usage follow the chat's rules.
 */

const log = createScopedLogger('hub-draft');

const input = z.object({
  kind: z.enum(['design', 'skill']),
  prompt: z.string().trim().min(3).max(4000),
  model: z.string().min(1).max(256),
  provider: z.object({ name: z.string().min(1).max(128) }).loose(),
});

const DESIGN_SYSTEM = `You are a senior product designer creating a design system for AI-generated web apps.
Reply with JSON only (no prose, no code fences) matching:
{"name": string (max 40 chars), "description": string (one sentence), "tags": string[] (max 4, lowercase),
 "tokens": {"mode": "light"|"dark"|"both",
   "colors": {"primary","primaryText","accent","background","surface","text","muted","border","success","warning","danger"} (each "#RRGGBB"),
   "fonts": {"heading": string, "body": string}, "radius": integer 0-32,
   "density": "compact"|"comfortable"|"spacious", "shadow": "none"|"soft"|"strong"},
 "instructions": string (5-8 markdown bullet points of concrete layout, component and interaction rules)}
Fonts must be from: ${FONT_CHOICES.join(', ')}.
Text on primary and body text must reach WCAG AA contrast. Make it distinctive, not generic.`;

const SKILL_SYSTEM = `You write reusable "skills": precise instructions that an AI app builder follows when building web apps.
Reply with JSON only (no prose, no code fences): {"name": string (max 40 chars), "description": string (one sentence),
"tags": string[] (max 4, lowercase), "instructions": string (6-12 markdown bullet points: concrete, testable rules,
libraries to use, patterns to follow and mistakes to avoid)}.`;

/** The outermost {...} in a reply, parsed; models sometimes wrap JSON in prose. */
function jsonObjectIn(reply: string): Record<string, unknown> {
  const open = reply.indexOf('{');
  const close = reply.lastIndexOf('}');

  if (open === -1 || close <= open) {
    throw new Error('No JSON in reply');
  }

  return JSON.parse(reply.slice(open, close + 1)) as Record<string, unknown>;
}

const knownFont = (font: unknown) => (FONT_CHOICES.includes(font as string) ? (font as string) : 'Inter');

/** Whatever tokens the model sent, completed from the defaults, with fonts limited to the offered list. */
function tokensFrom(sent: unknown): DesignTokens {
  const exact = designTokensSchema.safeParse(sent);
  const merged = exact.success ? exact.data : { ...DEFAULT_TOKENS, ...(typeof sent === 'object' ? sent : {}) };
  const fonts = (merged as Partial<DesignTokens>).fonts;

  const repaired = designTokensSchema.safeParse({
    ...merged,
    fonts: { heading: knownFont(fonts?.heading), body: knownFont(fonts?.body) },
  });

  return repaired.success ? repaired.data : DEFAULT_TOKENS;
}

const clip = (value: unknown, max: number) => String(value ?? '').slice(0, max);

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const member = isTeamModeConfigured(env) ? context.teamUser : null;

  if (!member) {
    return Response.json({ error: 'Sign in required' }, { status: 401 });
  }

  const ask = await readInput(request, input, 64 * 1024);

  if (!ask) {
    return Response.json({ error: 'Describe what you want in a sentence or two.' }, { status: 400 });
  }

  const outcome = await askOneShot({
    request,
    teamEnv: env,
    teamUser: member,
    env,
    routeTask: 'build',
    usageTask: 'hub-draft',
    picked: { model: ask.model, provider: ask.provider.name },
    question: {
      system: ask.kind === 'design' ? DESIGN_SYSTEM : SKILL_SYSTEM,
      user: ask.prompt,
      maxOutputTokens: 2000,
      temperature: 0.7,
      timeoutMs: 60_000,
    },
  });

  if (outcome.status === 'refused') {
    return outcome.response;
  }

  if (outcome.status === 'unavailable') {
    return Response.json({ error: 'No AI provider is available.' }, { status: 400 });
  }

  try {
    if (outcome.status === 'failed') {
      throw outcome.error;
    }

    const fields = jsonObjectIn(outcome.text);
    const tags = Array.isArray(fields.tags) ? fields.tags.slice(0, 4).map((tag) => clip(tag, 24)) : [];

    return Response.json({
      draft: {
        kind: ask.kind,
        name: clip(fields.name, 60),
        description: clip(fields.description, 240),
        tags,
        instructions: clip(fields.instructions, 20_000),
        tokens: ask.kind === 'design' ? tokensFrom(fields.tokens) : null,
      },
    });
  } catch (error) {
    log.warn('Hub draft failed', failureText(error));
    return Response.json({ error: 'The AI draft failed. Try again or describe it differently.' }, { status: 502 });
  }
}
