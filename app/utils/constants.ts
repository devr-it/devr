import { DEFAULT_PROVIDER_NAME, providerMetadata } from '~/lib/models/catalog';

export { PROVIDER_LIST } from '~/lib/models/catalog';

/* Where the project lives inside the in-browser runtime. */
const PROJECT_FOLDER = 'project';

export const WORK_DIR_NAME = PROJECT_FOLDER;
export const WORK_DIR = '/home/' + PROJECT_FOLDER;

/* Tag wrapping the user's manual file edits when they are sent along with a message. */
export const MODIFICATIONS_TAG_NAME: string = 'devr_file_modifications';

/*
 * Every user message starts with "[Model: x]\n\n[Provider: y]\n\n" so the server
 * knows which model to call. These pull the two names back out.
 */
export const MODEL_REGEX = new RegExp(String.raw`^\[Model: (.*?)\]\n\n`);
export const PROVIDER_REGEX = new RegExp(String.raw`\[Provider: (.*?)\]\n\n`);

export const DEFAULT_MODEL: string = 'claude-3-5-sonnet-latest';

/* Cookie that keeps a prompt typed before signing in. */
export const PROMPT_COOKIE_KEY: string = 'cachedPrompt';

/* Replies sent back as a tool's output when the person answers an approval request. */
export const TOOL_EXECUTION_APPROVAL = { APPROVE: 'Yes, approved.', REJECT: 'No, rejected.' } as const;

const toolFailure = (reason: string) => `Error: ${reason}`;

export const TOOL_NO_EXECUTE_FUNCTION = toolFailure('No execute function found on tool');
export const TOOL_EXECUTION_DENIED = toolFailure('User denied access to tool execution');
export const TOOL_EXECUTION_ERROR = toolFailure('An error occured while calling tool');

export const DEFAULT_PROVIDER = providerMetadata(DEFAULT_PROVIDER_NAME)!;

/** A project Devr can start from: where its files are and how it is shown. */
export type Starter = Readonly<{
  name: string;
  label: string;
  icon: string;
  repo: string;
  description: string;
  tags: string[];
}>;

/*
 * The starters offered on the home screen. `name` is what the model and saved
 * chats refer to, so it must not change; `label` is what people see.
 */
function starter(name: string, label: string, repo: string, iconKey: string, blurb: string, tagList: string): Starter {
  return {
    name,
    label,
    description: blurb,
    repo: `devr-it/template-${repo}`,
    tags: tagList.split(' '),
    icon: `i-devr:${iconKey}`,
  };
}

export const STARTER_TEMPLATES: Starter[] = [
  starter(
    'Full stack',
    'Full stack',
    'node',
    'fullstack',
    'React, Vite and Tailwind with a Hono API, Drizzle and Postgres (PGlite in the preview): the default for apps that save data',
    'fullstack react node hono drizzle postgres api database',
  ),
  starter(
    'Vite React',
    'React',
    'react',
    'react',
    'React, TypeScript, Vite and Tailwind CSS with no server: sites and tools that save nothing',
    'react vite tailwind frontend website app',
  ),
  starter(
    'FastAPI',
    'FastAPI',
    'fastapi',
    'fastapi',
    'FastAPI, SQLAlchemy, Alembic and Postgres with a React web app; previews on the Railway dev environment',
    'fastapi python sqlalchemy alembic postgres api database',
  ),
  starter(
    'NextJS',
    'Next.js',
    'nextjs',
    'nextjs',
    'Next.js with TypeScript and Tailwind CSS for server-rendered sites',
    'nextjs react typescript tailwind',
  ),
  starter(
    'Expo App',
    'Expo',
    'expo',
    'expo',
    'Expo and React Native for mobile apps on Android and iPhone',
    'mobile expo mobile-app android iphone',
  ),
  starter('Basic Astro', 'Astro', 'astro', 'astro', 'Astro for fast content sites and blogs', 'astro blog performance'),
  starter('Sveltekit', 'SvelteKit', 'sveltekit', 'svelte', 'SvelteKit with TypeScript', 'svelte sveltekit typescript'),
  starter('Vue', 'Vue', 'vue', 'vue', 'Vue 3 with TypeScript and Vite', 'vue typescript frontend'),
  starter('Angular', 'Angular', 'angular', 'angular', 'Angular with TypeScript', 'angular typescript frontend spa'),
  starter('SolidJS', 'SolidJS', 'solid', 'solidjs', 'SolidJS with TypeScript and Vite', 'solidjs typescript'),
  starter(
    'Vite Typescript',
    'TypeScript',
    'vanilla-ts',
    'typescript',
    'Plain TypeScript with Vite, no framework',
    'vite typescript minimal',
  ),
  starter(
    'Vanilla Vite',
    'JavaScript',
    'vanilla',
    'javascript',
    'Plain JavaScript with Vite, no framework',
    'vite vanilla-js minimal',
  ),
];
