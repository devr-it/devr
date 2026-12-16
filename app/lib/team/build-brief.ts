// @unocss-include
/*
 * The "brief" chosen on the start screen: which stack to build with and whether
 * to build a clickable MVP. Shared by the client (picker) and the server
 * (turned into system-prompt guidance in api.chat).
 */

export const STACK_IDS = ['auto', 'react', 'node-api', 'nextjs', 'fastapi'] as const;
export type StackId = (typeof STACK_IDS)[number];

export interface BuildBrief {
  stack: StackId;
  mvp: boolean;
}

export const DEFAULT_BRIEF: BuildBrief = { stack: 'auto', mvp: true };

export interface StackOption {
  id: StackId;
  label: string;
  hint: string;
  icon: string;

  /** Runs fully in the in-browser preview today. */
  runsInBrowser: boolean;
}

export const STACKS: StackOption[] = [
  { id: 'auto', label: 'Auto', hint: 'Devr picks the best fit', icon: 'i-ph:magic-wand', runsInBrowser: true },
  {
    id: 'react',
    label: 'React app',
    hint: 'React + Vite + Tailwind, with the built-in backend for sign-in and data',
    icon: 'i-ph:atom',
    runsInBrowser: true,
  },
  {
    id: 'node-api',
    label: 'React + Node API',
    hint: 'React front end, Hono API, Drizzle and Postgres (PGlite in the preview)',
    icon: 'i-ph:hexagon',
    runsInBrowser: true,
  },
  {
    id: 'nextjs',
    label: 'Next.js',
    hint: 'Full-stack Next.js (App Router) with route handlers',
    icon: 'i-ph:triangle',
    runsInBrowser: true,
  },
  {
    id: 'fastapi',
    label: 'FastAPI + React',
    hint: 'Python FastAPI, SQLAlchemy and Postgres with a React front end. Previews on the Railway dev environment.',
    icon: 'i-ph:lightning',
    runsInBrowser: false,
  },
];

/** The starter template (a STARTER_TEMPLATES name) for a stack picked on the start screen. */
export const STACK_TEMPLATES: Record<Exclude<StackId, 'auto'>, string> = {
  react: 'Vite React',
  'node-api': 'Full stack',
  nextjs: 'NextJS',
  fastapi: 'FastAPI',
};

export function parseBrief(value: unknown): BuildBrief {
  if (!value || typeof value !== 'object') {
    return DEFAULT_BRIEF;
  }

  const { stack } = value as Partial<BuildBrief>;

  return {
    stack: STACK_IDS.includes(stack as StackId) ? (stack as StackId) : 'auto',

    // Every build is a complete, working app; the old on/off choice is ignored.
    mvp: true,
  };
}

const STACK_RULES: Record<Exclude<StackId, 'auto'>, string> = {
  react: `- The Vite React starter: React + TypeScript + Vite + Tailwind CSS, React Router for pages, and no server of its own.
- Sign-in, users and saved data use Devr's built-in backend (studio.backend.json and the generated client).`,
  'node-api': `- The Full stack starter: React + TypeScript + Vite + Tailwind in src/, a Hono API in server/ (one @hono/zod-openapi routes file per resource under /api, documented at /docs), Drizzle tables in server/db/schema.ts with migrations in drizzle/, Postgres from DATABASE_URL and PGlite in the preview.
- Every input is validated with zod, errors share one shape ({ error: { code, message, fields? } }), and everything people save goes through the API into the database.`,
  nextjs: `- Next.js (App Router) + TypeScript + Tailwind CSS, with server logic in route handlers under app/api and server actions, and zod validation on every input.
- Saved data lives in Postgres through Drizzle ORM: DATABASE_URL in production, PGlite (Postgres in WebAssembly) in the preview, with migrations kept in the project.`,
  fastapi: `- The FastAPI starter: a Python API in app/ (routers per resource under /api, Pydantic v2 schemas, SQLAlchemy 2 models, Alembic migrations run on start, pytest tests, pinned requirements.txt) with Postgres from DATABASE_URL, and a React + TypeScript + Vite + Tailwind web app in src/ that calls /api through src/lib/api.ts.
- Python cannot run in the browser preview: only the web app starts here, and its /api calls go to the project's Railway dev environment. Say so in one line, and never stand in for the API with mock data.`,
};

/*
 * The product bar itself is in the build prompt; these only frame the turn:
 * a first build delivers the whole app, a follow-up keeps what works. Plan mode
 * receives them too, so they describe the outcome rather than a build step.
 */
const MVP_RULES = `This is a new app. Its first build delivers the complete, working app, not a mock-up: everything the request (and any attached Product brief) describes, in one run.`;

const MVP_FOLLOW_UP = `This project is a working app: keep every existing page, link and form working after your change, keep people's real data intact, and give anything new its empty, loading and error states.`;

/**
 * System-prompt guidance for a brief. The stack and
 * the full MVP rules shape the first build; later turns get a short reminder.
 */
export function briefPrompt(brief: BuildBrief, userTurns = 1): string {
  const parts: string[] = [];
  const firstBuild = userTurns <= 1;

  if (brief.stack !== 'auto' && firstBuild) {
    parts.push(
      `The person chose this stack for the project; keep it unless they ask otherwise:\n${STACK_RULES[brief.stack]}`,
    );
  }

  parts.push(firstBuild ? MVP_RULES : MVP_FOLLOW_UP);

  return `<build_brief>\n${parts.join('\n\n')}\n</build_brief>`;
}
