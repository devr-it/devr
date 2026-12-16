import { connectBrowserUse } from '~/lib/connectors/browser-use';
import { connectGitHub, githubConnection } from '~/lib/github/connection';

export type ConnectorActivationId = 'github' | 'browserUseCloud';

export async function activateConnector(connector: ConnectorActivationId, enteredApiKey = '') {
  const apiKey = enteredApiKey.trim();

  switch (connector) {
    case 'github': {
      const token = apiKey || githubConnection.get()?.token;

      if (!token) {
        throw new Error('Paste a GitHub token to connect.');
      }

      await connectGitHub(token);

      return;
    }

    case 'browserUseCloud': {
      await connectBrowserUse(apiKey);

      return;
    }
  }
}
