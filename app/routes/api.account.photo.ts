import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { getPhoto, removeOwnPhoto, saveOwnPhoto } from '~/lib/.server/team/account';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { PHOTO_MAX_BYTES, photoUrlFor } from '~/lib/team/account';

const noStore = { 'Cache-Control': 'no-store' };

function signInRequired() {
  return Response.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
}

// GET: the signed-in member's photo. With ?v=<version> it is cached, since a new photo gets a new version.
export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return signInRequired();
  }

  const photo = await withSql(env, (sql) => getPhoto(sql, user.id));

  if (!photo) {
    return new Response(null, { status: 404, headers: noStore });
  }

  const versioned = new URL(request.url).searchParams.get('v') === photo.updatedAt;

  return new Response(photo.data, {
    headers: {
      'Content-Type': photo.type,
      'Content-Length': String(photo.data.byteLength),
      'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

// POST multipart { photo }: replace the photo. DELETE: remove it (initials are shown instead).
export async function action({ request, context }: ActionFunctionArgs) {
  const env = getTeamEnv(context);
  const user = context.teamUser;

  if (!isTeamModeConfigured(env) || !user) {
    return signInRequired();
  }

  if (request.method === 'DELETE') {
    await withSql(env, (sql) => removeOwnPhoto(sql, user));
    return Response.json({ photoUrl: null }, { headers: noStore });
  }

  if (request.method !== 'POST') {
    return Response.json(
      { error: 'Method not allowed' },
      { status: 405, headers: { ...noStore, Allow: 'POST, DELETE' } },
    );
  }

  // Reject oversized uploads before reading them; multipart overhead is small next to the limit.
  const declared = Number(request.headers.get('Content-Length') ?? '0');

  if (declared > PHOTO_MAX_BYTES + 16 * 1024) {
    return Response.json({ error: 'That image is too large. Try a smaller one.' }, { status: 413, headers: noStore });
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get('photo');

  if (!file || typeof file === 'string') {
    return Response.json({ error: 'Choose an image to upload.' }, { status: 400, headers: noStore });
  }

  if (file.size > PHOTO_MAX_BYTES) {
    return Response.json({ error: 'That image is too large. Try a smaller one.' }, { status: 413, headers: noStore });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await withSql(env, (sql) => saveOwnPhoto(sql, user, { type: file.type, bytes }));

  if ('error' in result) {
    return Response.json(result, { status: 400, headers: noStore });
  }

  return Response.json({ photoUrl: photoUrlFor(result.version) }, { headers: noStore });
}
