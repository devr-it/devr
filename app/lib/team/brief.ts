import { z } from 'zod';

/*
 * Product brief: a rough prompt ("build me a roadmap app") becomes a full,
 * buildable product description before building starts. It travels with the
 * first request as an attached document, so the build and project memory
 * follow it, and the chat shows it as a card. Nothing waits for approval.
 */

export const BRIEF_DOCUMENT_NAME = 'Product brief';

/*
 * The stack is a fixed choice, so the starter template follows the brief
 * directly: Node + Postgres by default, FastAPI for Python work, and a plain
 * front end only when the app saves nothing. Unknown values fall back to the default.
 */
export const STACK_APPS = ['React + Node', 'React + FastAPI', 'React (no server)'] as const;
export const STACK_DATABASES = ['Postgres', 'MySQL', 'MongoDB', 'None'] as const;

export const briefStackSchema = z.object({
  app: z.enum(STACK_APPS).catch('React + Node'),
  database: z.enum(STACK_DATABASES).catch('Postgres'),
  reason: z
    .string()
    .trim()
    .catch('')
    .transform((reason) => reason.slice(0, 240)),
});

export type BriefStack = z.infer<typeof briefStackSchema>;

export const DEFAULT_STACK: BriefStack = { app: 'React + Node', database: 'Postgres', reason: '' };

/** The starter template (a STARTER_TEMPLATES name) for a brief's stack. */
export function starterForStack(stack: BriefStack): string {
  if (stack.app === 'React + FastAPI') {
    return 'FastAPI';
  }

  // Only an app with no server and nothing to save starts as a plain front end.
  if (stack.app === 'React (no server)' && stack.database === 'None') {
    return 'Vite React';
  }

  return 'Full stack';
}

/*
 * What the app needs to run, decided by the model as structured fields (never
 * from keywords): who uses it, how big it gets and which features it needs.
 * "Pick for me" (stack-advice.ts) uses these to choose where the app goes.
 */
export const briefNeedsSchema = z.object({
  audience: z.enum(['internal', 'public']).catch('internal'),
  scale: z.enum(['small', 'medium', 'large']).catch('small'),
  signIn: z.boolean().catch(true),
  uploads: z.boolean().catch(false),
  realtime: z.boolean().catch(false),
});

export type BriefNeeds = z.infer<typeof briefNeedsSchema>;

export const DEFAULT_NEEDS: BriefNeeds = {
  audience: 'internal',
  scale: 'small',
  signIn: true,
  uploads: false,
  realtime: false,
};

/*
 * The kind of app, chosen by the model as a structured field (never from
 * keywords). The team gallery groups apps by it.
 */
export const APP_CATEGORIES = [
  'Operations',
  'Sales & customers',
  'People & HR',
  'Finance',
  'Projects & tasks',
  'Data & reports',
  'Website & content',
  'Personal',
  'Other',
] as const;

export type AppCategory = (typeof APP_CATEGORIES)[number];

export const appCategorySchema = z.enum(APP_CATEGORIES).catch('Other');

export function isAppCategory(value: unknown): value is AppCategory {
  return typeof value === 'string' && (APP_CATEGORIES as readonly string[]).includes(value);
}

const list = (max: number) => z.array(z.string().trim().min(1).max(240)).max(max).default([]);

/*
 * The look the model picks for the app: one brand colour (it becomes the
 * starter's --color-primary token) and a few words on the feel. Optional, so
 * a missing or malformed look never drops the brief.
 */
export const briefLookSchema = z.object({
  brand: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  feel: z
    .string()
    .trim()
    .catch('')
    .transform((feel) => feel.slice(0, 160)),
});

export type BriefLook = z.infer<typeof briefLookSchema>;

export const briefSchema = z.object({
  title: z.string().trim().min(1).max(80),
  summary: z.string().trim().min(1).max(400),
  audience: z.string().trim().max(240).default(''),
  screens: list(10),
  data: list(10),
  roles: list(6),
  flows: list(8),
  criteria: list(10),
  stack: briefStackSchema.catch(DEFAULT_STACK),
  needs: briefNeedsSchema.catch(DEFAULT_NEEDS),
  category: appCategorySchema,
  look: briefLookSchema.optional().catch(undefined),
});

export type Brief = z.infer<typeof briefSchema>;

/** The model's JSON, tolerating a code fence or text around it. */
export function parseBrief(text: string): Brief | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');

  if (start < 0 || end <= start) {
    return null;
  }

  try {
    const parsed = briefSchema.safeParse(JSON.parse(text.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const section = (heading: string, items: string[]) =>
  items.length > 0 ? `\n## ${heading}\n${items.map((item) => `- ${item}`).join('\n')}\n` : '';

const stackLine = (stack: BriefStack) =>
  stack.database === 'None' ? `${stack.app}, no database.` : `${stack.app} with a ${stack.database} database.`;

const needsLine = (needs: BriefNeeds) => {
  const features = [
    needs.signIn ? 'sign-in' : null,
    needs.uploads ? 'file uploads' : null,
    needs.realtime ? 'live updates' : null,
  ]
    .filter(Boolean)
    .join(', ');

  return `${needs.audience === 'public' ? 'For the public' : 'For people inside the team'}, ${needs.scale} scale${
    features ? `; needs ${features}` : ''
  }.`;
};

/** The structured facts ride along in the document as a comment, so Publish can read them back later. */
const FACTS_TAG = 'devr-brief';
const FACTS = new RegExp(`<!--\\s*${FACTS_TAG}\\s+(\\{[^\\n]*?\\})\\s*-->`);

/** Stack and needs from a brief document (null for briefs written before they were stored). */
export function briefFactsFromMarkdown(
  markdown: string,
): { stack: BriefStack; needs: BriefNeeds; category: AppCategory } | null {
  const json = markdown.match(FACTS)?.[1];

  if (!json) {
    return null;
  }

  try {
    const raw = JSON.parse(json) as { stack?: unknown; needs?: unknown; category?: unknown };

    return {
      stack: briefStackSchema.catch(DEFAULT_STACK).parse(raw.stack ?? {}),
      needs: briefNeedsSchema.catch(DEFAULT_NEEDS).parse(raw.needs ?? {}),
      category: appCategorySchema.parse(raw.category),
    };
  } catch {
    return null;
  }
}

const lookSection = (look: BriefLook | undefined) =>
  look ? `\n## Look\n- Brand colour ${look.brand.toUpperCase()}${look.feel ? `; ${look.feel}` : ''}\n` : '';

export function briefMarkdown(brief: Brief): string {
  return `# ${brief.title}

${brief.summary}
${brief.audience ? `\n**For:** ${brief.audience}\n` : ''}${section('Screens', brief.screens)}${section(
    'What it saves',
    brief.data,
  )}${section('Who can do what', brief.roles)}${section('Key flows', brief.flows)}${section(
    'Done when',
    brief.criteria,
  )}
${lookSection(brief.look)}
## Under the hood
${stackLine(brief.stack)}${brief.stack.reason ? ` ${brief.stack.reason}` : ''}
${needsLine(brief.needs)}
<!-- ${FACTS_TAG} ${JSON.stringify({ stack: { app: brief.stack.app, database: brief.stack.database }, needs: brief.needs, category: brief.category })} -->
`;
}

/** Sections of a brief document for the chat card: title, summary and headed lists. */
export function briefSections(markdown: string) {
  const title = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? BRIEF_DOCUMENT_NAME;

  const summary =
    markdown
      .replace(/^#\s+.+$/m, '')
      .trim()
      .split(/\n\s*\n/)[0]
      ?.trim() ?? '';
  const sections = [...markdown.matchAll(/^##\s+(.+)\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/gm)].map(([, heading, body]) => ({
    heading: heading.trim(),
    items: body
      .split('\n')
      .map((line) => line.replace(/^[-*]\s+/, '').trim())
      .filter((line) => line && !line.startsWith('<!--')),
  }));

  return { title, summary, sections };
}

/**
 * Title, one-line summary and category of the brief carried in a message's
 * text (the first request), for the gallery. Null when there is no brief.
 */
export function briefCard(text: string): { title: string; summary: string; category: AppCategory } | null {
  const tagAt = text.search(FACTS);

  if (tagAt < 0) {
    return null;
  }

  const before = text.slice(0, tagAt);
  const headings = [...before.matchAll(/^#\s+.+$/gm)];
  const start = headings.at(-1)?.index ?? 0;
  const { title, summary } = briefSections(before.slice(start));

  return {
    title,
    summary: summary.replace(/\s+/g, ' ').slice(0, 280),
    category: briefFactsFromMarkdown(text)?.category ?? 'Other',
  };
}
