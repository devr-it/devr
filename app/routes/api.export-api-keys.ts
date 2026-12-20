import type { LoaderFunctionArgs } from 'react-router';
import { getApiKeysFromCookie } from '~/lib/api/cookies';

/**
 * Hands back the keys this browser stored in its own cookie, so the person can
 * take a copy of them. Keys from the server environment are never included:
 * they belong to whoever runs the deployment.
 */
export async function loader({ request }: LoaderFunctionArgs) {
  const ownKeys = getApiKeysFromCookie(request.headers.get('Cookie'));

  return Response.json(ownKeys, { headers: { 'Cache-Control': 'no-store' } });
}
