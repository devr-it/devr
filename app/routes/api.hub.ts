import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { readJsonBody } from '~/lib/.server/api/read-body';
import { soloBuiltInItems } from '~/lib/.server/chat/solo-library';
import {
  archiveItem,
  createItem,
  duplicateItem,
  exportSkills,
  getItem,
  getSelection,
  importSkills,
  LibraryError,
  listLibrary,
  setDefaultDesign,
  setSelection,
  updateItem,
} from '~/lib/.server/team/library';
import { requestMeta } from '~/lib/.server/team/security';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { isAdminRole } from '~/lib/team/roles';

/*
 * The Hub's skills and design systems (stored in the team library tables):
 *   GET  /api/hub[?project=<id>]  → { items, isAdmin, selection? }
 *        Solo mode (no team database): { items: the built-in ones, isAdmin: false, solo: true };
 *        the person's own items are kept in the browser (persistence/solo-library.ts).
 *   GET  /api/hub?solo=1          → the same in solo mode, { solo: false } in team mode (no sign-in needed).
 *   POST /api/hub { op: create | update | duplicate | delete | set-default | import | select, ... }
 * Skill packs from GitHub are read by /api/hub/skill-pack.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

function fail(error: unknown) {
  if (error instanceof LibraryError) {
    return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
  }

  console.error('Hub API failed', error);

  return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500, headers: NO_STORE });
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env)) {
    return Response.json({ items: soloBuiltInItems(), isAdmin: false, solo: true }, { headers: NO_STORE });
  }

  // The composer asks this to find out whether the Hub lives in the browser.
  if (new URL(request.url).searchParams.get('solo') === '1') {
    return Response.json({ solo: false }, { headers: NO_STORE });
  }

  if (!user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE });
  }

  try {
    const params = new URL(request.url).searchParams;
    const project = params.get('project');

    // ?id= one item in full; ?export=skills every skill in full (for download).
    if (params.get('id')) {
      const item = await withSql(env, (sql) => getItem(sql, user, params.get('id')));
      return Response.json({ item }, { headers: NO_STORE });
    }

    if (params.get('export') === 'skills') {
      const skills = await withSql(env, (sql) => exportSkills(sql, user));
      return Response.json({ skills }, { headers: NO_STORE });
    }

    const data = await withSql(env, async (sql) => ({
      items: await listLibrary(sql, user, { summary: params.get('full') !== '1' }),
      isAdmin: isAdminRole(user.role),
      selection: project ? await getSelection(sql, user, project) : undefined,
    }));

    return Response.json(data, { headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}

export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers: NO_STORE });
  }

  let body: Record<string, unknown>;

  try {
    body = (await readJsonBody(request, { maxBytes: 6 * 1024 * 1024 })) as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'Request too large or malformed.' }, { status: 413, headers: NO_STORE });
  }

  const meta = requestMeta(request);

  try {
    const result = await withSql(env, async (sql) => {
      switch (body?.op) {
        case 'create':
          return { item: await createItem(sql, user, body.item, meta) };
        case 'update':
          return { item: await updateItem(sql, user, body.id, body.item, meta) };
        case 'duplicate':
          return { item: await duplicateItem(sql, user, body.id, meta) };
        case 'delete':
          await archiveItem(sql, user, body.id, meta);
          return { ok: true };
        case 'set-default':
          await setDefaultDesign(sql, user, body.id, meta);
          return { ok: true };
        case 'import':
          return await importSkills(sql, user, body, meta);
        case 'select':
          return { selection: await setSelection(sql, user, body.project, body.selection) };
        default:
          throw new LibraryError('Unknown operation.');
      }
    });

    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    return fail(error);
  }
}
