import { api, ApiError } from './api';

/*
 * Connecting people's own tools (Google Sheets, Slack, ...) from the web app.
 * The server does the work (server/connections.ts, server/routes/connections.ts);
 * the browser only opens the tool's sign-in in a pop-up. No token ever reaches
 * this page.
 */

export interface Connection {
  provider: string;
  label: string;
  mode: 'per-person' | 'shared';
  connected: boolean;
  connectedAt: string | null;
  broken: boolean;
  available: boolean;
  canManage: boolean;
}

export const listConnections = () => api<Connection[]>('/connections');

export const disconnectTool = (provider: string) =>
  api<{ disconnected: number }>(`/connections/${encodeURIComponent(provider)}`, { method: 'DELETE' });

/** Opens the tool's sign-in in a pop-up and resolves once it is connected. Call it from a click. */
export async function connectTool(provider: string): Promise<Connection> {
  // Opened right away, while the click still counts, so pop-up blockers allow it.
  const popup = window.open('', 'devr-connect', 'width=520,height=720');

  if (!popup) {
    throw new ApiError('Allow pop-ups for this page to connect.', 400);
  }

  try {
    const { connectLink } = await api<{ connectLink: string }>(`/connections/${encodeURIComponent(provider)}/connect`, {
      method: 'POST',
    });
    popup.location.href = connectLink;
  } catch (error) {
    popup.close();
    throw error;
  }

  const deadline = Date.now() + 10 * 60 * 1000;
  let closedChecks = 0;

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));

    const item = (await listConnections().catch(() => [])).find((connection) => connection.provider === provider);

    if (item?.connected) {
      popup.close();
      return item;
    }

    if (popup.closed && ++closedChecks > 2) {
      throw new ApiError('Connecting was cancelled.', 400);
    }
  }

  throw new ApiError('Connecting took too long. Try again.', 408);
}
