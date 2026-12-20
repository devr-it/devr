import type { LoaderFunction } from 'react-router';
import { credentialsFor } from '~/lib/.server/models';
import { getApiKeysFromCookie } from '~/lib/api/cookies';
import { providerMetadata } from '~/lib/models/catalog';

/** GET /api/check-env-key?provider=Name → { isSet }: whether a key for that service is available. */
export const loader: LoaderFunction = async ({ context, request }) => {
  const provider = new URL(request.url).searchParams.get('provider') ?? '';

  if (!providerMetadata(provider)?.config.apiTokenKey) {
    return Response.json({ isSet: false });
  }

  const { apiKey } = credentialsFor(provider, {
    apiKeys: getApiKeysFromCookie(request.headers.get('Cookie')),
    serverEnv: context?.cloudflare?.env,
  });

  return Response.json({ isSet: Boolean(apiKey) });
};
