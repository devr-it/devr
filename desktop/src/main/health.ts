import { net } from 'electron';
import { interpretHealth, validateServerUrl } from './url';

/** Calls <server>/api/health and says whether a Devr server answered. */
export async function checkServer(input: string): Promise<{ ok: boolean; message: string; url?: string }> {
  const v = validateServerUrl(input);

  if (!v.ok) {
    return { ok: false, message: v.error };
  }

  try {
    const response = await getHealth(`${v.url}/api/health`);
    let body: unknown = null;

    try {
      body = await response.json();
    } catch {
      body = null;
    }

    return { ...interpretHealth(response.status, body), url: v.url };
  } catch (error) {
    const name = (error as Error)?.name;
    return {
      ok: false,
      message:
        name === 'TimeoutError' || name === 'AbortError'
          ? 'The server took too long to answer.'
          : 'Could not reach this server. Check the address and your connection.',
    };
  }
}

/**
 * Node's fetch connects quickly; Chromium's network stack (net.fetch) follows system proxy settings but its first
 * connection to a host can be slow. Try direct first, then fall back to net.fetch for proxied networks.
 */
async function getHealth(url: string): Promise<Response> {
  const init = { headers: { accept: 'application/json' }, redirect: 'follow', cache: 'no-store' } as const;

  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
  } catch {
    return net.fetch(url, { ...init, signal: AbortSignal.timeout(8000) } as RequestInit);
  }
}
