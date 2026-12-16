import type { LoaderFunction } from 'react-router';
import { environmentValue } from '~/lib/.server/models';
import { SELF_HOSTED_PROVIDERS, providerMetadata } from '~/lib/models/catalog';

interface ConfiguredProvider {
  name: string;
  isConfigured: boolean;
  configMethod: 'environment' | 'none';
}

/** Rejects empty values and the placeholders left in example env files. */
function realValue(value: string | undefined): value is string {
  return Boolean(value) && !value!.includes('your_') && !value!.endsWith('_here');
}

/**
 * GET /api/configured-providers: which self-hosted model servers the server's
 * environment already points at, so settings can turn them on by themselves.
 * Only an explicit address (or key) counts, never a built-in default.
 */
export const loader: LoaderFunction = async ({ context }) => {
  const env = context?.cloudflare?.env;

  const providers: ConfiguredProvider[] = SELF_HOSTED_PROVIDERS.map((name) => {
    const config = providerMetadata(name)?.config ?? {};
    const address = environmentValue(env, config.baseUrlKey);
    const key = environmentValue(env, config.apiTokenKey);

    const isConfigured = (realValue(address) && /^https?:\/\//.test(address)) || (realValue(key) && key.length > 10);

    return { name, isConfigured, configMethod: isConfigured ? 'environment' : 'none' };
  });

  return Response.json({ providers });
};
