import { connectBrowserUse } from '~/lib/connectors/browser-use';
import { connectGitHub, githubConnection } from '~/lib/github/connection';

/** How each built-in connector is turned on with a key; a blank key is the connector's to refuse. */
const CONNECT = {
  async github(key: string) {
    const token = key || githubConnection.get()?.token;

    if (!token) {
      throw new Error('Paste a GitHub token to connect.');
    }

    await connectGitHub(token);
  },

  browserUseCloud: connectBrowserUse,
};

export type ConnectorActivationId = keyof typeof CONNECT;

export async function activateConnector(id: ConnectorActivationId, typedKey = ''): Promise<void> {
  await CONNECT[id](typedKey.trim());
}
