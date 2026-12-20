/*
 * The first-run setup's steps and the checks behind them: photo, provider
 * key, MCP servers. Pure, so the dialog only collects input and saves.
 */

export const SETUP_STEPS = [
  {
    key: 'profile',
    title: 'Set up Devr',
    description: 'Tell Devr what to call you, or leave it empty. Settings has your name and photo.',
  },
  {
    key: 'provider',
    title: 'Choose who answers',
    description:
      'Devr builds with your own AI account. Pick the service and paste its key, or skip this and add it in Settings → Models.',
  },
  {
    key: 'mcp',
    title: 'Add outside tools',
    description:
      'MCP servers give Devr extra tools while it builds. Paste their JSON here, or leave it as it is and add them in Settings.',
  },
  {
    key: 'appearance',
    title: 'Pick a look',
    description: 'Light or dark, and how Devr behaves. Settings has these too.',
  },
] as const;

export type SetupStepKey = (typeof SETUP_STEPS)[number]['key'];

export const LAST_STEP = SETUP_STEPS.length - 1;

export const EMPTY_MCP_TEXT = JSON.stringify({ mcpServers: {} }, null, 2);

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

/** Why a chosen photo cannot be used, or undefined when it can. */
export function photoProblem(file: { type: string; size: number }): string | undefined {
  if (!file.type.startsWith('image/')) {
    return 'Choose an image file.';
  }

  if (file.size > MAX_PHOTO_BYTES) {
    return 'Choose an image no larger than 2 MB.';
  }

  return undefined;
}

export type McpParse<T> = { ok: true; config: T } | { ok: false; error: string };

/** The MCP text as a config with an `mcpServers` object, or what is wrong with it. */
export function parseMcpText<T extends { mcpServers: Record<string, unknown> }>(text: string): McpParse<T> {
  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'The JSON could not be read.' };
  }

  const servers = (value as { mcpServers?: unknown } | null)?.mcpServers;

  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    return { ok: false, error: 'Include an mcpServers object in the JSON.' };
  }

  return { ok: true, config: value as T };
}

/*
 * Onboarding is an explicit choice: only the chosen provider is switched on,
 * and only when a key came with it. More can be enabled later in Settings.
 */
export function providerSwitches(names: string[], chosen: string, key: string): Record<string, boolean> {
  const enabled = Boolean(chosen && key.trim());

  return Object.fromEntries(names.map((name) => [name, enabled && name === chosen]));
}

/** The stored keys with the new one added, or undefined when there is nothing to save. */
export function keysWithNew(
  stored: Record<string, string>,
  provider: string,
  key: string,
): Record<string, string> | undefined {
  const trimmed = key.trim();

  return provider && trimmed ? { ...stored, [provider]: trimmed } : undefined;
}
