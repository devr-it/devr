import type { LoaderFunctionArgs } from 'react-router';
import { allModels, providerModels, resolveProvider } from '~/lib/.server/models';
import { getApiKeysFromCookie, getProviderSettingsFromCookie } from '~/lib/api/cookies';
import { DEFAULT_PROVIDER_NAME, PROVIDER_LIST } from '~/lib/models/catalog';
import type { ProviderMetadata } from '~/lib/models/types';
import type { ProviderInfo } from '~/types/model';

/** Strips a service down to what the browser may see (no server-only settings). */
function forBrowser({ name, icon, staticModels, getApiKeyLink, labelForGetApiKey }: ProviderMetadata): ProviderInfo {
  return { name, icon, staticModels, getApiKeyLink, labelForGetApiKey };
}

/**
 * Model catalogue for the composer.
 *   /api/models               every model from the services this person can reach
 *   /api/models/:provider     one service only
 *   ?providers=A,B            narrow the full list to the named services
 */
export async function loader({ request, params, context }: LoaderFunctionArgs) {
  const cookies = request.headers.get('Cookie');
  const env = context.cloudflare?.env as unknown as Record<string, string> | undefined;

  const reach = {
    apiKeys: getApiKeysFromCookie(cookies),
    providerSettings: getProviderSettingsFromCookie(cookies),
    serverEnv: env,
  };

  let modelList;

  if (params.provider) {
    modelList = await providerModels(params.provider, reach);
  } else {
    const wanted = new URL(request.url).searchParams.get('providers');
    modelList = await allModels({ ...reach, only: wanted?.split(',').filter(Boolean) });
  }

  return Response.json({
    modelList,
    providers: PROVIDER_LIST.map(forBrowser),
    defaultProvider: forBrowser(resolveProvider(DEFAULT_PROVIDER_NAME)),
  });
}
