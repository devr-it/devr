import { sandboxConfig } from '~/lib/.server/sandbox/client';
import { isTeamModeConfigured, type TeamEnv } from '~/lib/.server/team/sql';

/*
 * Where this server's projects run, decided in one place so the page headers and the browser agree:
 *
 * - 'sandboxes': a sandbox runner is set up (SANDBOX_RUNNER_URL and SANDBOX_RUNNER_SECRET) and
 *   the server has team storage (DATABASE_URL). Sandboxes belong to signed-in members, so a
 *   solo server (no database) never uses them, even with a runner configured.
 * - 'in-browser': everything else. The page then needs cross-origin isolation for the in-browser
 *   runtime (Community only; Devr Cloud has none and shows that previews are unavailable).
 */

export type ProjectRuntimeChoice = 'sandboxes' | 'in-browser';

export function projectRuntimeChoice(env: unknown): ProjectRuntimeChoice {
  const values = (env ?? {}) as Record<string, string | undefined>;

  return sandboxConfig(values) && isTeamModeConfigured(values as unknown as TeamEnv) ? 'sandboxes' : 'in-browser';
}

/*
 * Pages that never run a project. They skip the isolation headers so popups keep their opener:
 * "Sign in with Devr" from an app preview opens /app-signin (through /login and the OAuth
 * callback when needed), and under `Cross-Origin-Opener-Policy: same-origin` the preview would
 * lose its handle on the popup and report the sign-in as cancelled.
 */
const POPUP_PAGES = [/^\/app-signin\/?$/, /^\/login\/?$/, /^\/auth\/[^/]+(\/callback)?\/?$/];

/** True when a page at this path needs `Cross-Origin-Embedder-Policy`/`-Opener-Policy` for the in-browser runtime. */
export function pageNeedsIsolation(env: unknown, pathname: string): boolean {
  return projectRuntimeChoice(env) === 'in-browser' && !POPUP_PAGES.some((page) => page.test(pathname));
}
