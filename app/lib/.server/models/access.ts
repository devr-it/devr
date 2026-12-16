import { providerMetadata } from '~/lib/models/catalog';
import type { IProviderSetting } from '~/types/model';

/**
 * Everything that can say how to reach a service for one request: keys the
 * person or workspace supplied (by service name), per-service settings such as
 * a local server's address, and the server's environment.
 */
export interface ModelAccess {
  apiKeys?: Record<string, string>;
  providerSettings?: Record<string, IProviderSetting>;
  serverEnv?: unknown;
}

export interface Credentials {
  apiKey?: string;
  baseUrl?: string;
}

/** A non-empty value from the request's environment, then the process's. */
export function environmentValue(env: unknown, name: string | undefined): string | undefined {
  if (!name) {
    return undefined;
  }

  const own = (env as Record<string, unknown> | undefined)?.[name];

  if (typeof own === 'string' && own.trim()) {
    return own.trim();
  }

  const fromProcess = typeof process !== 'undefined' ? process.env?.[name] : undefined;

  return fromProcess?.trim() || undefined;
}

function insideDocker(env: unknown): boolean {
  return environmentValue(env, 'RUNNING_IN_DOCKER') === 'true';
}

/**
 * Key: the one supplied for this service, else its environment variable.
 * Address: the person's setting, else the environment, else the default.
 * On a shared server (team mode) the person's address is ignored: the server
 * would otherwise call any address a member names, inside its own network
 * too, and send the service's key there. Admins set those addresses in the
 * server's environment instead.
 * Inside Docker, "localhost" means the container, so a local model server on
 * the host is reached through host.docker.internal instead.
 */
export function credentialsFor(provider: string, access: ModelAccess = {}): Credentials {
  const meta = providerMetadata(provider);

  if (!meta) {
    return {};
  }

  const apiKey = access.apiKeys?.[provider]?.trim() || environmentValue(access.serverEnv, meta.config.apiTokenKey);

  const shared = Boolean(environmentValue(access.serverEnv, 'DATABASE_URL'));

  let baseUrl =
    (!shared && access.providerSettings?.[provider]?.baseUrl?.trim()) ||
    environmentValue(access.serverEnv, meta.config.baseUrlKey) ||
    meta.config.baseUrl;

  if (baseUrl) {
    baseUrl = baseUrl.replace(/\/+$/, '');

    if (insideDocker(access.serverEnv)) {
      baseUrl = baseUrl.replace(/\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/, '//host.docker.internal');
    }
  }

  return { apiKey: apiKey || undefined, baseUrl: baseUrl || undefined };
}

/** The error every call path recognises as "no usable key". */
export function missingKey(provider: string): Error {
  return new Error(`Missing API key for ${provider}. Add one in settings, then try again.`);
}
