import { createRequestHandler, RouterContextProvider, type ServerBuild } from 'react-router';
import { kickEditionChores, warnIfEditionMisconfigured } from '~/lib/.server/edition';
import { kickOutbox } from '~/lib/.server/email';
import { withRedactedErrors } from '~/lib/.server/net/redact-response';
import type { TeamUser } from '~/lib/.server/team/auth';
import { canonicalRedirect } from '~/lib/.server/team/canonical-host';
import {
  describeFailedRequest,
  flushServerErrors,
  installErrorCapture,
  noteServerError,
  pendingServerErrors,
} from '~/lib/.server/team/error-log';
import { teamGate } from '~/lib/.server/team/gate';
import { withSecurityHeaders } from '~/lib/.server/team/headers';
import { currentOrgId, inNoOrg, inOrg } from '~/lib/.server/team/tenant';
import { withWorkspaceKeys } from '~/lib/.server/team/workspace-keys';
import { MCPService } from '~/lib/services/mcpService';
import { installConsoleRedaction } from '~/utils/redact';

/*
 * The Studio's Worker entry. Per request: send other host names to the public
 * one, apply the team sign-in gate, then let React Router answer with a context
 * that carries the settings (`cloudflare.env`) and the signed-in member.
 */

// Server logs never show secrets (API keys, tokens, Bearer values, passwords in URLs)...
installConsoleRedaction();

// ...and console.error output is also kept, redacted, for the admin view in Settings → Help.
installErrorCapture();

// Custom connectors: one connector service per organization (never shared between them).
MCPService.useScopeKey(() => currentOrgId() ?? '');

type Settings = Record<string, unknown>;

type StudioContext = RouterContextProvider & {
  cloudflare: { env: Env; ctx: ExecutionContext };
  teamUser: TeamUser | null;
};

/* Vite swaps the virtual id for the compiled routes; types/ declares it loosely, hence the cast. */
const loadRoutes = () => import('virtual:react-router/server-build') as unknown as Promise<ServerBuild>;

const renderRoutes = createRequestHandler(loadRoutes, import.meta.env.MODE);

/** Keys saved on the setup pages fill gaps in the environment (real variables always win). */
async function studioContext(env: Env, ctx: ExecutionContext, user: TeamUser | null): Promise<StudioContext> {
  const context = new RouterContextProvider() as StudioContext;
  const settings = await withWorkspaceKeys(env as Settings);

  context.cloudflare = { env: settings as Env, ctx };
  context.teamUser = user;

  return context;
}

async function answer(request: Request, context: StudioContext, env: Env, ctx: ExecutionContext) {
  const saveErrors = () => ctx.waitUntil(flushServerErrors(env as never));

  try {
    const routed = await renderRoutes(request, context);

    if (routed.status >= 500) {
      noteServerError('request', describeFailedRequest(request, routed.status));
    }

    // Saved after the reply goes out, together with any a failed write left behind.
    if (pendingServerErrors().length) {
      saveErrors();
    }

    return routed;
  } catch (error) {
    const detail = error instanceof Error ? error.message : '';
    noteServerError('request', `${describeFailedRequest(request, 500)}: ${detail}`);
    saveErrors();
    throw error;
  }
}

const worker: ExportedHandler<Env> = {
  async fetch(request, env, ctx) {
    // Once per process: the edition warns, by name only, about settings it is missing.
    warnIfEditionMisconfigured(env);

    // The Studio has one public address (PUBLIC_HOST); other names redirect to it.
    const redirect = canonicalRedirect(request, env as Settings);

    if (redirect) {
      return redirect;
    }

    // In team mode every page but login and invites needs a session. The gate starts with no organization.
    const gate = await inNoOrg(() => teamGate(request, env as never));

    if ('response' in gate) {
      return withSecurityHeaders(request, gate.response);
    }

    /*
     * Everything else runs in the signed-in person's organization (docs/organizations.md):
     * every database connection it opens is scoped to it by row-level security. Signed out,
     * there is no organization and tenant tables are empty.
     */
    return inOrg(gate.user?.orgId ?? null, async () => {
      const context = await studioContext(env, ctx, gate.user);

      // Emails that failed before are retried (at most once a minute) after the reply.
      kickOutbox(context.cloudflare.env as never, (pending) => ctx.waitUntil(pending));
      kickEditionChores(context.cloudflare.env, (pending) => ctx.waitUntil(pending));

      const response = await answer(request, context, env, ctx);

      return withSecurityHeaders(request, await withRedactedErrors(response));
    });
  },
};

export default worker;
