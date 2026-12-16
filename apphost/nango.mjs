/*
 * Nango (https://nango.dev) through its HTTP API, no SDK. Mirrors
 * app/lib/.server/connections/nango.ts in Devr (the ConnectionProvider
 * interface): start a sign-in, list and remove one owner's connections, and
 * forward a call with the token added inside Nango. Tokens never come back.
 * Nango runs as its own service (Elastic-licensed core), never bundled here.
 */

const DEFAULT_TIMEOUT_MS = 30_000;
const PROXY_TIMEOUT_MS = 120_000;

export class ConnectionError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'ConnectionError';
    this.code = code;
    this.status = status;
  }
}

/** The owner a Nango connection is tagged with (tags, or the older end_user). */
export function ownerOf(connection) {
  return connection?.tags?.end_user_id ?? connection?.end_user?.id ?? '';
}

export function createNango({ serverUrl, secretKey, connectUrl = '', transport = fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!serverUrl || !secretKey) {
    throw new ConnectionError(
      'not_configured',
      'Connections are not set up yet. A Devr admin adds Nango in Workspace keys.',
      503,
    );
  }

  const base = new URL(serverUrl).href.replace(/\/+$/, '');
  const connectBase = String(connectUrl || 'https://connect.nango.dev').replace(/\/+$/, '');

  async function call(method, path, body) {
    let response;

    try {
      response = await transport(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${secretKey}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new ConnectionError('unreachable', 'The connection service could not be reached. Try again.');
    }

    if (response.status === 401 || response.status === 403) {
      throw new ConnectionError('unauthorized', 'The connection service refused Devr’s key. Ask a Devr admin.');
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      console.warn(`Nango ${method} ${path.split('?')[0]} answered ${response.status}`, detail.slice(0, 300));
      throw new ConnectionError(
        response.status === 404 ? 'not_connected' : 'provider_error',
        `The connection service had a problem (error ${response.status}). Try again in a minute.`,
        response.status === 404 ? 404 : 502,
      );
    }

    return response.status === 204 ? null : response.json().catch(() => null);
  }

  return {
    id: 'nango',

    async listIntegrations() {
      const data = await call('GET', '/integrations');
      const items = data?.data ?? data?.configs ?? [];

      return items
        .filter((item) => item.unique_key && item.provider)
        .map((item) => ({
          key: item.unique_key,
          provider: item.provider,
          displayName: item.display_name ?? item.provider,
        }));
    },

    async createConnectSession({ owner, appId, integration, scopes = [], person = {} }) {
      const body = {
        tags: { end_user_id: owner, organization_id: appId },
        end_user: {
          id: owner,
          ...(person.email ? { email: person.email } : {}),
          ...(person.name ? { display_name: person.name } : {}),
        },
        allowed_integrations: [integration],
      };

      if (scopes.length) {
        body.integrations_config_defaults = {
          [integration]: { connection_config: { oauth_scopes_override: scopes.join(',') } },
        };
      }

      const data = await call('POST', '/connect/sessions', body);
      const token = data?.data?.token;

      if (!token) {
        throw new ConnectionError('provider_error', 'The connection service did not start the sign-in. Try again.');
      }

      return {
        connectLink: data.data.connect_link || `${connectBase}/?session_token=${encodeURIComponent(token)}`,
        expiresAt: data.data.expires_at ?? '',
      };
    },

    async listConnections(owner, integration) {
      const query = new URLSearchParams({ 'tags[end_user_id]': owner, endUserId: owner });
      const data = await call('GET', `/connections?${query}`);

      // Re-checked here: a service that ignored the filter must still never hand over someone else's connection.
      return (data?.connections ?? [])
        .filter((item) => ownerOf(item) === owner)
        .filter((item) => !integration || item.provider_config_key === integration)
        .filter((item) => item.connection_id && item.provider_config_key)
        .map((item) => ({
          id: item.connection_id,
          integration: item.provider_config_key,
          provider: item.provider ?? item.provider_config_key,
          owner,
          createdAt: item.created ?? item.created_at ?? '',
          broken: Array.isArray(item.errors) && item.errors.length > 0,
        }))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },

    async deleteConnection(connectionId, integration) {
      const query = new URLSearchParams({ provider_config_key: integration });

      try {
        await call('DELETE', `/connections/${encodeURIComponent(connectionId)}?${query}`);
      } catch (error) {
        if (error?.code !== 'not_connected') {
          throw error;
        }
      }
    },

    async proxy({ connectionId, integration, method, path, headers = {}, body }) {
      const sent = {
        Authorization: `Bearer ${secretKey}`,
        'Connection-Id': connectionId,
        'Provider-Config-Key': integration,
      };

      for (const [name, value] of Object.entries(headers)) {
        sent[name.toLowerCase() === 'content-type' ? 'Content-Type' : `Nango-Proxy-${name}`] = value;
      }

      try {
        return await transport(`${base}/proxy/${path}`, {
          method,
          headers: sent,
          body,
          redirect: 'manual',
          signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
        });
      } catch {
        throw new ConnectionError('unreachable', 'The connection service could not be reached. Try again.');
      }
    },
  };
}
