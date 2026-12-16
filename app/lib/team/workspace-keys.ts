/*
 * Workspace keys: the AI and service keys an admin can save in the browser
 * (first-run setup, then the Workspace keys page) instead of editing server
 * environment variables. Shared by the server and the setup pages; values only
 * ever live on the server.
 *
 * Precedence: a server environment variable always wins over a saved value.
 */

export type WorkspaceKeyGroup = 'ai' | 'integration';

export interface WorkspaceKeyField {
  /** The environment variable name the value is exposed as on the server. */
  name: string;
  label: string;
  placeholder: string;

  /** Not a secret (an id): still stored encrypted, but the hint may show more. */
  plain?: boolean;
}

export interface WorkspaceKeyService {
  id: string;
  group: WorkspaceKeyGroup;
  name: string;

  /** One plain sentence: what it is for. */
  what: string;

  /** Where to get it. */
  link: string;
  linkLabel: string;
  fields: WorkspaceKeyField[];

  /** "Test" makes a tiny request to the service with the first field. */
  testable: boolean;
  recommended?: boolean;

  /** Step-by-step guides shown on the card, one per way of setting it up. */
  guides?: { title: string; steps: string[] }[];
}

export const WORKSPACE_SERVICES: WorkspaceKeyService[] = [
  {
    id: 'openrouter',
    group: 'ai',
    name: 'OpenRouter',
    what: 'One key, every major model: Claude, GPT and more. Devr picks the right one for each step. Recommended.',
    link: 'https://openrouter.ai/keys',
    linkLabel: 'Get a key at openrouter.ai',
    fields: [{ name: 'OPEN_ROUTER_API_KEY', label: 'API key', placeholder: 'sk-or-…' }],
    testable: true,
    recommended: true,
  },
  {
    id: 'anthropic',
    group: 'ai',
    name: 'Anthropic (Claude)',
    what: 'Claude, straight from Anthropic. Use it instead of OpenRouter, or as well.',
    link: 'https://console.anthropic.com/settings/keys',
    linkLabel: 'Get a key at console.anthropic.com',
    fields: [{ name: 'ANTHROPIC_API_KEY', label: 'API key', placeholder: 'sk-ant-…' }],
    testable: true,
  },
  {
    id: 'openai',
    group: 'ai',
    name: 'OpenAI',
    what: 'GPT, straight from OpenAI. Use it instead of OpenRouter, or as well.',
    link: 'https://platform.openai.com/api-keys',
    linkLabel: 'Get a key at platform.openai.com',
    fields: [{ name: 'OPENAI_API_KEY', label: 'API key', placeholder: 'sk-…' }],
    testable: true,
  },
  {
    id: 'google',
    group: 'ai',
    name: 'Google Gemini',
    what: 'Use Gemini models.',
    link: 'https://aistudio.google.com/app/apikey',
    linkLabel: 'Get a key at aistudio.google.com',
    fields: [{ name: 'GOOGLE_GENERATIVE_AI_API_KEY', label: 'API key', placeholder: 'AIza…' }],
    testable: true,
  },
  {
    id: 'railway',
    group: 'integration',
    name: 'Railway',
    what: 'Gives each published app its own server and database on your Railway account.',
    link: 'https://railway.com/account/tokens',
    linkLabel: 'Create a token at railway.com/account/tokens',
    fields: [
      { name: 'RAILWAY_API_TOKEN', label: 'Token', placeholder: 'Paste your Railway token' },
      {
        name: 'RAILWAY_WORKSPACE_ID',
        label: 'Workspace ID',
        placeholder: 'Shown in your workspace settings',
        plain: true,
      },
    ],
    testable: false,
  },
  {
    id: 'github',
    group: 'integration',
    name: 'GitHub',
    what: 'Gives each published app its own code repository, and lets Devr import from GitHub without hitting its limits.',
    link: 'https://github.com/settings/personal-access-tokens/new',
    linkLabel: 'Create a token at github.com/settings',
    fields: [
      { name: 'GITHUB_TOKEN', label: 'Access token', placeholder: 'github_pat_…' },
      {
        name: 'DEVR_GITHUB_ORG',
        label: 'Organization for app repositories (optional)',
        placeholder: 'devr-it',
        plain: true,
      },
    ],
    testable: true,
  },
  {
    id: 'resend',
    group: 'integration',
    name: 'Resend (email)',
    what: 'Lets your workspace send email through Resend.',
    link: 'https://resend.com/api-keys',
    linkLabel: 'Create a key at resend.com/api-keys',
    fields: [{ name: 'RESEND_API_KEY', label: 'API key', placeholder: 're_…' }],
    testable: true,
  },
  {
    id: 'nango',
    group: 'integration',
    name: 'Connections (Nango)',
    what: 'Lets the apps you build show “Connect Google Sheets”, “Connect Slack” and hundreds more, so each person works with their own tools. Devr keeps every token inside Nango; apps and the AI never see one.',
    link: 'https://nango.dev/docs/guides/platform/self-hosting/self-hosting',
    linkLabel: 'About Nango',
    fields: [
      {
        name: 'NANGO_SERVER_URL',
        label: 'Nango address',
        placeholder: 'https://api.nango.dev or http://nango-server:3003',
        plain: true,
      },
      { name: 'NANGO_SECRET_KEY', label: 'Secret key', placeholder: 'From Nango: Environment settings → Secret key' },
      {
        name: 'NANGO_CONNECT_URL',
        label: 'Connect screen address (optional)',
        placeholder: 'https://connect.nango.dev or http://localhost:3009',
        plain: true,
      },
    ],
    testable: true,
    guides: [
      {
        title: 'On your own server (free, next to Devr)',
        steps: [
          'On the Devr server, run ./install.sh --with-connections (or: docker compose --profile nango up -d). It starts Nango with its own database.',
          'Open Nango’s dashboard at http://<your server>:3003 and sign in with NANGO_DASHBOARD_USERNAME and NANGO_DASHBOARD_PASSWORD from .env.',
          'In Environment settings, copy the Secret key and paste it below.',
          'Nango address: http://nango-server:3003. Connect screen address: the address people’s browsers reach port 3009 on, like http://<your server>:3009.',
          'In Integrations, add each tool your apps should connect to (for example Google Sheets), with your own OAuth app for that tool.',
        ],
      },
      {
        title: 'Nango Cloud (nothing to run)',
        steps: [
          'Create an account at app.nango.dev.',
          'In Environment settings, copy the Secret key and paste it below.',
          'Nango address: https://api.nango.dev. Leave the connect screen address empty.',
          'In Integrations, add each tool your apps should connect to (for example Google Sheets).',
        ],
      },
    ],
  },
];

export const WORKSPACE_KEY_NAMES: string[] = WORKSPACE_SERVICES.flatMap((service) =>
  service.fields.map((field) => field.name),
);

export const AI_KEY_NAMES: string[] = WORKSPACE_SERVICES.filter((service) => service.group === 'ai').flatMap(
  (service) => service.fields.map((field) => field.name),
);

export function isWorkspaceKeyName(value: unknown): value is string {
  return typeof value === 'string' && WORKSPACE_KEY_NAMES.includes(value);
}

export function serviceForKey(name: string): WorkspaceKeyService | undefined {
  return WORKSPACE_SERVICES.find((service) => service.fields.some((field) => field.name === name));
}

/** Where a key's effective value comes from. Never carries the value itself. */
export interface WorkspaceKeyStatus {
  name: string;
  source: 'environment' | 'saved' | 'none';

  /** Last 4 characters of a saved value, for telling keys apart. */
  hint: string;
}

/** Answer of /api/workspace-keys: a message for people, never a key. */
export interface WorkspaceKeyActionResult {
  ok: boolean;
  intent: 'save' | 'remove' | 'test';
  name: string;
  message: string;
}

/** Empty strings and the `your_..._here` placeholders from .env.example do not count as set. */
export function hasUsableValue(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && !value.includes('your_') && !value.trim().endsWith('_here')
  );
}

export const MAX_WORKSPACE_KEY_LENGTH = 4096;
