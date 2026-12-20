import type { LoaderFunctionArgs } from 'react-router';
import { routingEnv, workspaceAvailability } from '~/lib/.server/llm/inference/routing';
import { getApiKeysFromCookie, getProviderSettingsFromCookie } from '~/lib/api/cookies';
import { pickerGroups } from '~/lib/team/model-catalog';

/*
 * The named models the prompt box may offer: only models this workspace can
 * actually use, from the services that have a key (saved workspace keys,
 * server settings, or the person's own keys). Never returns a key.
 */
export async function loader({ context, request }: LoaderFunctionArgs) {
  const cookieHeader = request.headers.get('Cookie');
  const apiKeys = getApiKeysFromCookie(cookieHeader);
  const settings = getProviderSettingsFromCookie(cookieHeader);
  const available = await workspaceAvailability(routingEnv(context.cloudflare?.env), apiKeys);

  // A service the person switched off in Settings stays off here too.
  const providers = available.providers.filter((name) => settings?.[name]?.enabled !== false);

  return Response.json(
    { providers, groups: pickerGroups({ ...available, providers }) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
