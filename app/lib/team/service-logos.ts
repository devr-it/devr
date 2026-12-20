/*
 * Real logos for the services Devr connects to (AI providers, code hosts, servers, databases, file storage,
 * email and the tools apps connect to). The files live in public/logos and come from open icon sets: LobeHub Icons
 * (MIT), Simple Icons (CC0) and Devicon (MIT). The marks are trademarks of their owners, used only to name the service.
 */

const LOGO_FILES = new Set([
  'airtable',
  'anthropic',
  'asana',
  'aws',
  'azure',
  'bedrock',
  'calendly',
  'clickup',
  'cloudflare',
  'cohere',
  'coolify',
  'cerebras',
  'deepseek',
  'fireworks',
  'moonshot',
  'zai',
  'discord',
  'docker',
  'dropbox',
  'figma',
  'fly',
  'gemini',
  'github',
  'gitlab',
  'gmail',
  'google',
  'google-calendar',
  'google-cloud',
  'google-cloud-storage',
  'google-drive',
  'google-sheets',
  'groq',
  'hubspot',
  'huggingface',
  'hyperbolic',
  'intercom',
  'jira',
  'linear',
  'lmstudio',
  'mailgun',
  'mistral',
  'mongodb',
  'mysql',
  'neon',
  'netlify',
  'notion',
  'ollama',
  'openai',
  'openrouter',
  'perplexity',
  'postgres',
  'railway',
  'render',
  'resend',
  'salesforce',
  'shopify',
  'slack',
  'stripe',
  'supabase',
  'together',
  'trello',
  'twilio',
  'typeform',
  'vercel',
  'webflow',
  'wordpress',
  'xai',
  'zendesk',
  'zoom',
]);

/** Other names the same service goes by across Devr (hosting slots, model providers, connectors). */
const ALIASES: Record<string, string> = {
  // AI providers, by their workspace-key id or model-provider name.
  'google-gemini': 'gemini',
  googlegenerativeai: 'gemini',
  'amazon-bedrock': 'bedrock',
  amazonbedrock: 'bedrock',
  'lm-studio': 'lmstudio',
  'hugging-face': 'huggingface',
  'together-ai': 'together',
  'x-ai': 'xai',
  grok: 'xai',
  claude: 'anthropic',
  'z-ai': 'zai',
  zhipu: 'zai',
  kimi: 'moonshot',

  // Servers.
  'cloud-run': 'google-cloud',
  'azure-container-apps': 'azure',
  'aws-app-runner': 'aws',
  'fly-io': 'fly',

  // Databases: the engine for the ones Railway runs, the company for the rest.
  'railway-postgres': 'postgres',
  'railway-mysql': 'mysql',
  'railway-mongo': 'mongodb',
  postgresql: 'postgres',
  'mongodb-atlas': 'mongodb',
  'cloud-sql': 'google-cloud',
  'azure-postgres': 'azure',
  'aws-rds': 'aws',
  'render-postgres': 'render',
  'fly-postgres': 'fly',
  'coolify-database': 'coolify',

  // File storage.
  s3: 'aws',
  r2: 'cloudflare',
  gcs: 'google-cloud-storage',
  'azure-blob': 'azure',
  'supabase-storage': 'supabase',

  // Tools apps connect to.
  'google-sheet': 'google-sheets',
  googlesheets: 'google-sheets',
  'google-mail': 'gmail',
  googledrive: 'google-drive',
  googlecalendar: 'google-calendar',
};

/** Hosts of MCP servers and APIs that identify a known service, for connectors added by URL. */
const HOSTS: [RegExp, string][] = [
  [/(^|\.)stripe\.com$/, 'stripe'],
  [/(^|\.)github(copilot)?\.com$/, 'github'],
  [/(^|\.)gitlab\.com$/, 'gitlab'],
  [/(^|\.)linear\.app$/, 'linear'],
  [/(^|\.)notion\.(com|so)$/, 'notion'],
  [/(^|\.)slack\.com$/, 'slack'],
  [/(^|\.)atlassian\.(com|net)$/, 'jira'],
  [/(^|\.)supabase\.(com|co)$/, 'supabase'],
  [/(^|\.)vercel\.(com|app)$/, 'vercel'],
  [/(^|\.)netlify\.(com|app)$/, 'netlify'],
  [/(^|\.)cloudflare\.com$/, 'cloudflare'],
  [/(^|\.)figma\.com$/, 'figma'],
  [/(^|\.)hubspot\.com$/, 'hubspot'],
  [/(^|\.)asana\.com$/, 'asana'],
  [/(^|\.)airtable\.com$/, 'airtable'],
  [/(^|\.)shopify\.com$/, 'shopify'],
  [/(^|\.)zapier\.com$/, ''],
  [/(^|\.)resend\.com$/, 'resend'],
  [/(^|\.)anthropic\.com$/, 'anthropic'],
  [/(^|\.)openai\.com$/, 'openai'],
  [/(^|\.)railway\.(com|app)$/, 'railway'],
  [/(^|\.)sentry\.io$/, ''],
];

function normalise(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s*\(.*\)\s*/g, '')
    .replace(/[\s_.]+/g, '-');
}

/** The logo file name for a service id or name, or null when there is no real logo for it. */
export function logoKeyFor(idOrName: string | undefined | null): string | null {
  if (!idOrName) {
    return null;
  }

  const key = normalise(idOrName);
  const candidates = [key, key.replace(/-/g, '')];

  for (const candidate of candidates) {
    if (LOGO_FILES.has(candidate)) {
      return candidate;
    }

    const alias = ALIASES[candidate];

    if (alias) {
      return alias;
    }
  }

  return null;
}

/** The logo for a connector added by URL, from its host name. */
export function logoKeyForUrl(url: string | undefined | null): string | null {
  if (!url) {
    return null;
  }

  try {
    const host = new URL(url).hostname.toLowerCase();

    for (const [pattern, key] of HOSTS) {
      if (pattern.test(host)) {
        return key || null;
      }
    }
  } catch {
    return null;
  }

  return null;
}

export function logoSrc(key: string): string {
  return `/logos/${key}.svg`;
}
