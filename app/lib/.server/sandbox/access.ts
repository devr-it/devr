/*
 * Which browser calls reach a project's sandbox, and what access each needs. Anything not
 * listed here is refused before it leaves the Studio.
 */

export type Needed = 'view' | 'edit';

export interface SandboxCall {
  /** Where the runner serves it, below /sandboxes/:id. */
  target: string;
  needed: Needed;
  stream: boolean;
}

const COMMAND = '[0-9a-f-]{36}';

const RULES: { method: string; path: RegExp; needed: Needed; stream?: boolean; runner?: boolean }[] = [
  { method: 'POST', path: /^start$/, needed: 'edit', runner: true },
  { method: 'GET', path: /^status$/, needed: 'view', runner: true },
  { method: 'POST', path: /^stop$/, needed: 'edit', runner: true },

  // Says the project is being looked at; never starts a sandbox.
  { method: 'POST', path: /^touch$/, needed: 'view', runner: true },
  { method: 'POST', path: /^preview-link$/, needed: 'view', runner: true },
  { method: 'GET', path: /^files$/, needed: 'view' },
  { method: 'PUT', path: /^files$/, needed: 'edit' },
  { method: 'POST', path: /^mkdir$/, needed: 'edit' },
  { method: 'GET', path: /^file$/, needed: 'view' },
  { method: 'PUT', path: /^file$/, needed: 'edit' },
  { method: 'DELETE', path: /^file$/, needed: 'edit' },
  { method: 'POST', path: /^edit$/, needed: 'edit' },
  { method: 'POST', path: /^move$/, needed: 'edit' },
  { method: 'POST', path: /^search$/, needed: 'view' },
  { method: 'GET', path: /^ports$/, needed: 'view' },
  { method: 'GET', path: /^events$/, needed: 'view', stream: true },
  { method: 'GET', path: /^exec$/, needed: 'view' },
  { method: 'POST', path: /^exec$/, needed: 'edit' },
  { method: 'GET', path: new RegExp(`^exec/${COMMAND}$`), needed: 'view' },
  { method: 'GET', path: new RegExp(`^exec/${COMMAND}/stream$`), needed: 'view', stream: true },
  { method: 'POST', path: new RegExp(`^exec/${COMMAND}/input$`), needed: 'edit' },
  { method: 'POST', path: new RegExp(`^exec/${COMMAND}/kill$`), needed: 'edit' },
];

export function sandboxCall(method: string, path: string): SandboxCall | null {
  const clean = path.replace(/^\/+|\/+$/g, '');

  for (const rule of RULES) {
    if (rule.method === method && rule.path.test(clean)) {
      return {
        target: rule.runner ? (clean === 'status' ? '' : `/${clean}`) : `/agent/${clean}`,
        needed: rule.needed,
        stream: Boolean(rule.stream),
      };
    }
  }

  return null;
}

/**
 * A project's sandbox name: derived from the project's id (never the id itself, so runner
 * logs and container names reveal nothing about projects).
 */
export async function sandboxIdFor(projectId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`devr:project:${projectId}`));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

  return `p${hex.slice(0, 40)}`;
}
