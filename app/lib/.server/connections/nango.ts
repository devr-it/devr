import {
  ConnectionError,
  type ConnectionProvider,
  type ConnectionRecord,
  type ConnectSession,
  type ConnectSessionInput,
  type Integration,
  type ProxyCall,
  type Transport,
} from './provider';

/*
 * Nango (https://nango.dev) through its HTTP API, no SDK. Nango runs as its own
 * service (self-hosted with docker compose --profile nango, or Nango Cloud):
 * its core is Elastic-licensed, so it is never bundled into Devr.
 *
 *   POST   /connect/sessions               start a sign-in for one owner and one integration
 *   GET    /connections?tags[end_user_id]= the owner's connections
 *   DELETE /connections/<id>               disconnect
 *   ANY    /proxy/<path>                   call the tool's API; Nango adds the token
 *
 * Each connection is tagged with its owner ("<app>:<person>" or "<app>:shared")
 * and the app, and every lookup re-checks the tag here, so a Nango that ignored
 * the filter could still never hand one owner's connection to another.
 * Mirrored by apphost/nango.mjs.
 */

export interface NangoOptions {
  /** Nango's API address: https://api.nango.dev, or your own (http://nango-server:3003). */
  serverUrl: string;
  secretKey: string;

  /** Connect screen address, for Nango versions that return no connect link (Cloud: https://connect.nango.dev). */
  connectUrl?: string;
  transport?: Transport;
  timeoutMs?: number;
}

interface NangoConnection {
  id?: number | string;
  connection_id?: string;
  provider_config_key?: string;
  provider?: string;
  created?: string;
  created_at?: string;
  tags?: Record<string, string> | null;
  end_user?: { id?: string } | null;
  errors?: unknown[];
}

const DEFAULT_TIMEOUT_MS = 30_000;
const PROXY_TIMEOUT_MS = 120_000;

export function normalizeServerUrl(value: string): string {
  const url = new URL(value.trim());

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The Nango address must start with https:// (or http:// on your own network).');
  }

  return url.href.replace(/\/+$/, '');
}

/** The owner a Nango connection is tagged with (tags, or the older end_user). */
export function ownerOf(connection: NangoConnection): string {
  return connection.tags?.end_user_id ?? connection.end_user?.id ?? '';
}

export class NangoProvider implements ConnectionProvider {
  readonly id = 'nango';
  readonly label = 'Nango';

  readonly #base: string;
  readonly #secret: string;
  readonly #connectUrl: string;
  readonly #transport: Transport;
  readonly #timeoutMs: number;

  constructor(options: NangoOptions) {
    if (!options.serverUrl || !options.secretKey) {
      throw new ConnectionError(
        'not_configured',
        'Connections are not set up yet. An admin adds the Nango address and secret key in Workspace keys.',
        503,
      );
    }

    this.#base = normalizeServerUrl(options.serverUrl);
    this.#secret = options.secretKey;
    this.#connectUrl = (options.connectUrl ?? '').replace(/\/+$/, '');
    this.#transport = options.transport ?? ((url, init) => fetch(url, init));
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async #call(method: string, path: string, body?: unknown): Promise<unknown> {
    let response: Response;

    try {
      response = await this.#transport(`${this.#base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.#secret}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      throw new ConnectionError('unreachable', 'The connection service (Nango) could not be reached. Try again.');
    }

    if (response.status === 401 || response.status === 403) {
      throw new ConnectionError(
        'unauthorized',
        'Nango did not accept the secret key. An admin can check it in Workspace keys.',
        502,
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      console.warn(`Nango ${method} ${path.split('?')[0]} answered ${response.status}`, detail.slice(0, 300));
      throw new ConnectionError(
        response.status === 404 ? 'not_connected' : 'provider_error',
        `Nango had a problem (error ${response.status}). Try again in a minute.`,
        response.status === 404 ? 404 : 502,
      );
    }

    if (response.status === 204) {
      return null;
    }

    return response.json().catch(() => null);
  }

  async listIntegrations(): Promise<Integration[]> {
    const data = (await this.#call('GET', '/integrations')) as {
      data?: { unique_key?: string; provider?: string; display_name?: string; logo?: string }[];
      configs?: { unique_key?: string; provider?: string }[];
    } | null;

    // Older Nango versions answer { configs: [...] }.
    const items = data?.data ?? data?.configs ?? [];

    return items
      .filter((item) => item.unique_key && item.provider)
      .map((item) => ({
        key: item.unique_key!,
        provider: item.provider!,
        displayName: (item as { display_name?: string }).display_name ?? item.provider!,
        logo: (item as { logo?: string }).logo,
      }));
  }

  async createConnectSession(input: ConnectSessionInput): Promise<ConnectSession> {
    const body: Record<string, unknown> = {
      tags: { end_user_id: input.owner, organization_id: input.appId },

      // Older self-hosted versions read the owner from end_user.
      end_user: {
        id: input.owner,
        ...(input.person?.email ? { email: input.person.email } : {}),
        ...(input.person?.name ? { display_name: input.person.name } : {}),
      },
      allowed_integrations: [input.integration],
    };

    if (input.scopes.length) {
      body.integrations_config_defaults = {
        [input.integration]: { connection_config: { oauth_scopes_override: input.scopes.join(',') } },
      };
    }

    const data = (await this.#call('POST', '/connect/sessions', body)) as {
      data?: { token?: string; expires_at?: string; connect_link?: string };
    } | null;

    const token = data?.data?.token;

    if (!token) {
      throw new ConnectionError('provider_error', 'Nango did not start the sign-in. Try again.');
    }

    const connectLink =
      data?.data?.connect_link ||
      `${this.#connectUrl || 'https://connect.nango.dev'}/?session_token=${encodeURIComponent(token)}`;

    return { connectLink, token, expiresAt: data?.data?.expires_at ?? '' };
  }

  async listConnections(owner: string, integration?: string): Promise<ConnectionRecord[]> {
    const query = new URLSearchParams({ 'tags[end_user_id]': owner, endUserId: owner });
    const data = (await this.#call('GET', `/connections?${query}`)) as { connections?: NangoConnection[] } | null;

    return (data?.connections ?? [])
      .filter((item) => ownerOf(item) === owner)
      .filter((item) => !integration || item.provider_config_key === integration)
      .filter((item) => item.connection_id && item.provider_config_key)
      .map((item) => ({
        id: item.connection_id!,
        integration: item.provider_config_key!,
        provider: item.provider ?? item.provider_config_key!,
        owner,
        createdAt: item.created ?? item.created_at ?? '',
        broken: Array.isArray(item.errors) && item.errors.length > 0,
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async deleteConnection(connectionId: string, integration: string): Promise<void> {
    const query = new URLSearchParams({ provider_config_key: integration });

    try {
      await this.#call('DELETE', `/connections/${encodeURIComponent(connectionId)}?${query}`);
    } catch (error) {
      // Already gone is what disconnect wants.
      if (!(error instanceof ConnectionError && error.code === 'not_connected')) {
        throw error;
      }
    }
  }

  async proxy(call: ProxyCall): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#secret}`,
      'Connection-Id': call.connectionId,
      'Provider-Config-Key': call.integration,
    };

    for (const [name, value] of Object.entries(call.headers)) {
      // Content-Type travels as is; other headers reach the tool through Nango's forwarding prefix.
      headers[name.toLowerCase() === 'content-type' ? 'Content-Type' : `Nango-Proxy-${name}`] = value;
    }

    try {
      return await this.#transport(`${this.#base}/proxy/${call.path}`, {
        method: call.method,
        headers,
        body: call.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
      });
    } catch {
      throw new ConnectionError('unreachable', 'The connection service (Nango) could not be reached. Try again.');
    }
  }
}
