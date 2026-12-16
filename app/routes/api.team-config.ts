import type { LoaderFunctionArgs } from 'react-router';
import { aiKeysPolicy, listMemberKeys } from '~/lib/.server/team/member-keys';
import { getTeamEnv, isTeamModeConfigured, withSql } from '~/lib/.server/team/sql';
import { editionName } from '~/lib/edition';
import { AUTO_MODEL, ROUTED_PROVIDERS } from '~/lib/team/model-catalog';
import { PROVIDER_LIST } from '~/utils/constants';

/*
 * Team defaults for the browser: which AI providers have a key on the server
 * (those are switched on for everyone automatically, the rest are hidden) and
 * which model new chats start with. Values only, never the keys themselves.
 *
 * TEAM_DEFAULT_PROVIDER / TEAM_DEFAULT_MODEL override the defaults.
 */

/* Auto works with whichever of Anthropic, OpenRouter and OpenAI has a key. */
const FALLBACK_MODELS: Record<string, string> = {
  Anthropic: AUTO_MODEL,
  OpenRouter: AUTO_MODEL,
  OpenAI: AUTO_MODEL,
  Google: 'gemini-2.5-pro',
};

function hasValue(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('your_') && !value.endsWith('_here');
}

export async function loader({ context }: LoaderFunctionArgs) {
  const env = getTeamEnv(context) as Record<string, unknown>;

  if (!isTeamModeConfigured(env)) {
    return Response.json({ teamMode: false }, { headers: { 'Cache-Control': 'no-store' } });
  }

  // The person's own keys (Settings → Models) switch their services on for them too.
  const user = context.teamUser;

  /*
   * Not in 'shared' mode: there everyone builds on the organization's key only.
   * Devr Cloud: everyone builds on the platform's keys, so personal keys never switch services on.
   */
  const own =
    user && editionName(env) !== 'cloud'
      ? await withSql(env as never, async (sql) =>
          (await aiKeysPolicy(sql)) === 'shared' ? [] : listMemberKeys(sql, user.id),
        ).catch(() => [])
      : [];

  const serverProviders = PROVIDER_LIST.filter((provider) => {
    const tokenKey = provider.config?.apiTokenKey;
    return (tokenKey ? hasValue(env[tokenKey]) : false) || own.some((key) => key.provider === provider.name);
  }).map((provider) => provider.name);

  // With their own keys, a person's builds use only those services, so start there.
  const ownFirst =
    own.length > 0 ? ROUTED_PROVIDERS.find((name) => own.some((key) => key.provider === name)) : undefined;

  const requestedProvider = hasValue(env.TEAM_DEFAULT_PROVIDER) ? env.TEAM_DEFAULT_PROVIDER : undefined;

  const defaultProvider =
    ownFirst ??
    (requestedProvider && serverProviders.includes(requestedProvider)
      ? requestedProvider
      : (ROUTED_PROVIDERS.find((name) => serverProviders.includes(name)) ?? serverProviders[0]));

  const defaultModel = hasValue(env.TEAM_DEFAULT_MODEL)
    ? env.TEAM_DEFAULT_MODEL
    : defaultProvider
      ? (FALLBACK_MODELS[defaultProvider] ??
        PROVIDER_LIST.find((provider) => provider.name === defaultProvider)?.staticModels[0]?.name)
      : undefined;

  return Response.json(
    {
      teamMode: true,
      providers: serverProviders,
      defaultProvider,
      defaultModel,

      // Devr Cloud: AI runs on the platform's keys, so nobody is asked for a key of their own.
      platformKeysOnly: editionName(env) === 'cloud',
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
