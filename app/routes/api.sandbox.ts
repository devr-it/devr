import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { sandboxCall, sandboxIdFor } from '~/lib/.server/sandbox/access';
import { SandboxClient, sandboxConfig, SandboxError } from '~/lib/.server/sandbox/client';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { requireProjectAccess, StoreError } from '~/lib/.server/team/store';

/*
 * /api/sandbox/:project/<call>: the browser's way into its project's sandbox. The member must
 * have view or edit access to the project (per call, see access.ts); the runner secret and the
 * sandbox's own key never reach the browser.
 */

const noStore = { 'Cache-Control': 'no-store' };
const MAX_BODY = 12 * 1024 * 1024;

const fail = (status: number, error: string, code = 'sandbox_error') =>
  Response.json({ error, code }, { status, headers: noStore });

async function handle(request: Request, context: unknown, params: Record<string, string | undefined>) {
  const env = getTeamEnv(context) as Record<string, string | undefined>;
  const config = sandboxConfig(env);
  const user = (context as { teamUser?: Parameters<typeof requireProjectAccess>[1] }).teamUser;

  if (!config || !isTeamModeConfigured(getTeamEnv(context))) {
    return fail(404, 'Sandboxes are not set up on this server.', 'not_configured');
  }

  if (!user) {
    return fail(401, 'Sign in required.', 'unauthorized');
  }

  const project = params.project ?? '';
  const call = sandboxCall(request.method, params['*'] ?? '');

  if (!call || !project || project.length > 200) {
    return fail(404, 'No such sandbox call.', 'not_found');
  }

  let projectId: string;

  try {
    projectId = await withSql(getTeamEnv(context), async (sql) => {
      await requireProjectAccess(sql, user, project, call.needed);

      const [row] = await sql<{ id: string }[]>`
        select id from team_projects where id = ${project} or url_id = ${project}
        order by (id = ${project}) desc limit 1`;

      return row.id;
    });
  } catch (error) {
    if (error instanceof StoreError) {
      return fail(error.status, error.message, 'forbidden');
    }

    throw error;
  }

  let body: unknown;

  if (request.method !== 'GET' && request.method !== 'DELETE') {
    const length = Number(request.headers.get('Content-Length') ?? 0);

    if (length > MAX_BODY) {
      return fail(413, 'That is too large to send to the sandbox.', 'too_large');
    }

    const text = await request.text();

    if (text.length > MAX_BODY) {
      return fail(413, 'That is too large to send to the sandbox.', 'too_large');
    }

    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      return fail(400, 'The body is not valid JSON.', 'bad_json');
    }
  }

  const client = new SandboxClient(config);

  try {
    const upstream = await client.forward(await sandboxIdFor(projectId), request.method, call.target, {
      search: new URL(request.url).search,
      body,
      stream: call.stream,
      signal: call.stream ? request.signal : undefined,
    });

    const headers = new Headers(noStore);
    headers.set('Content-Type', upstream.headers.get('Content-Type') ?? 'application/json');

    if (call.stream) {
      headers.set('X-Accel-Buffering', 'no');
    }

    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    if (error instanceof SandboxError) {
      return fail(error.status, error.message, error.code);
    }

    console.error('[sandbox] call failed', call.target, (error as Error)?.message);

    return fail(500, 'The sandbox could not do that.');
  }
}

export const loader = ({ request, context, params }: LoaderFunctionArgs) => handle(request, context, params);
export const action = ({ request, context, params }: ActionFunctionArgs) => handle(request, context, params);
