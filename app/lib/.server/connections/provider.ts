import type { ProxyPlan } from '~/lib/team/connections';

/*
 * The connection service behind "Connect Google Sheets" in a built app. Devr
 * talks to it only through this interface, so the service can be swapped
 * (Nango today; others later) without touching apps. Implementations never
 * return a token: they start a sign-in, list and remove connections, and
 * forward a call with the stored token added on their side.
 */

/** An integration the workspace has set up in the connection service. */
export interface Integration {
  /** Its key in the service (Nango's "unique key"). */
  key: string;

  /** The catalogue id, like "google-sheet". */
  provider: string;
  displayName: string;
  logo?: string;
}

/** A person's (or an app's shared) connected account. Never carries credentials. */
export interface ConnectionRecord {
  /** The service's id for the connection. */
  id: string;
  integration: string;
  provider: string;

  /** Whose it is: "<app>:<person>" or "<app>:shared" (see connectionOwner). */
  owner: string;
  createdAt: string;

  /** The service reports a problem (for example the person revoked access). */
  broken: boolean;
}

export interface ConnectSessionInput {
  owner: string;
  appId: string;
  integration: string;
  scopes: string[];

  /** Shown in the service's dashboard to tell people apart. */
  person?: { email?: string; name?: string };
}

export interface ConnectSession {
  /** Where the person signs in to the tool (opens the service's connect screen). */
  connectLink: string;
  token: string;
  expiresAt: string;
}

export interface ProxyCall extends ProxyPlan {
  connectionId: string;
  integration: string;
}

export interface ConnectionProvider {
  readonly id: string;
  readonly label: string;
  listIntegrations(): Promise<Integration[]>;
  createConnectSession(input: ConnectSessionInput): Promise<ConnectSession>;

  /** Connections of exactly this owner (and integration, when given). */
  listConnections(owner: string, integration?: string): Promise<ConnectionRecord[]>;
  deleteConnection(connectionId: string, integration: string): Promise<void>;

  /** Forwards one call to the tool's API with the stored token. The raw response comes back. */
  proxy(call: ProxyCall): Promise<Response>;
}

export type ConnectionErrorCode =
  'not_configured' | 'unreachable' | 'unauthorized' | 'integration_missing' | 'not_connected' | 'provider_error';

export class ConnectionError extends Error {
  constructor(
    readonly code: ConnectionErrorCode,
    message: string,
    readonly status = 502,
  ) {
    super(message);
    this.name = 'ConnectionError';
  }
}

/** What fetch the providers use; tests pass a fake. */
export type Transport = (url: string, init: RequestInit) => Promise<Response>;
