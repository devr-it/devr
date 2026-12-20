import { NangoProvider } from './nango';
import { ConnectionError, type ConnectionProvider, type Transport } from './provider';
import { hasUsableValue } from '~/lib/team/workspace-keys';

/*
 * The workspace's connection service, from Workspace keys (NANGO_SERVER_URL,
 * NANGO_SECRET_KEY, NANGO_CONNECT_URL) or the same names in the environment.
 * The app host reads the same keys (apphost/connections.mjs).
 */

export function connectionsConfigured(env: Record<string, unknown>): boolean {
  return hasUsableValue(env.NANGO_SERVER_URL) && hasUsableValue(env.NANGO_SECRET_KEY);
}

export function connectionProviderFromEnv(env: Record<string, unknown>, transport?: Transport): ConnectionProvider {
  return new NangoProvider({
    serverUrl: hasUsableValue(env.NANGO_SERVER_URL) ? env.NANGO_SERVER_URL : '',
    secretKey: hasUsableValue(env.NANGO_SECRET_KEY) ? env.NANGO_SECRET_KEY : '',
    connectUrl: hasUsableValue(env.NANGO_CONNECT_URL) ? env.NANGO_CONNECT_URL : undefined,
    transport,
  });
}

/** "Test" on the Workspace keys card: lists the integrations, which only reads. */
export async function testConnectionService(
  input: { serverUrl: string; secretKey: string },
  transport?: Transport,
): Promise<{ ok: boolean; message: string }> {
  if (!input.serverUrl) {
    return { ok: false, message: 'Add the Nango address first.' };
  }

  if (!input.secretKey) {
    return { ok: false, message: 'Save Nango’s secret key first, then test.' };
  }

  try {
    const provider = new NangoProvider({ ...input, transport, timeoutMs: 10_000 });
    const integrations = await provider.listIntegrations();

    if (!integrations.length) {
      return {
        ok: true,
        message:
          'It works. Nango accepted the key. Next, add the tools your apps should connect to under Integrations in Nango.',
      };
    }

    const names = integrations.map((item) => item.displayName).slice(0, 5);

    return {
      ok: true,
      message: `It works. Apps can connect to: ${names.join(', ')}${integrations.length > names.length ? ', …' : ''}.`,
    };
  } catch (error) {
    if (error instanceof ConnectionError) {
      return { ok: false, message: error.message };
    }

    return { ok: false, message: error instanceof Error ? error.message : 'That Nango address is not valid.' };
  }
}
