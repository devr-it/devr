import { CONNECTIONS } from './hosting';
import { WORKSPACE_SERVICES, type WorkspaceKeyStatus } from './workspace-keys';

/*
 * The Team page's "Connections" overview: every service the workspace can connect to, with whether it is connected
 * and where to manage it. Only booleans and names leave the server.
 */

export type ConnectionGroup = 'ai' | 'hosting' | 'tools';

export interface ConnectionTile {
  id: string;
  name: string;
  group: ConnectionGroup;
  connected: boolean;

  /** Devr can't connect to it yet. */
  soon?: boolean;
  href: string;
}

export const CONNECTION_GROUPS: { id: ConnectionGroup; label: string }[] = [
  { id: 'ai', label: 'AI models' },
  { id: 'hosting', label: 'Code, hosting and data' },
  { id: 'tools', label: 'Email and people’s tools' },
];

export function connectionOverview(
  keyStatuses: WorkspaceKeyStatus[],
  hostingStatuses: { id: string; connected: boolean }[],
): ConnectionTile[] {
  const isSet = (name: string | undefined) =>
    Boolean(name && keyStatuses.find((status) => status.name === name && status.source !== 'none'));

  const tiles = new Map<string, ConnectionTile>();

  for (const service of WORKSPACE_SERVICES) {
    tiles.set(service.id, {
      id: service.id,
      name: service.id === 'nango' ? 'Nango' : service.name.replace(/\s*\(.*\)\s*$/, ''),
      group: service.group === 'ai' ? 'ai' : service.id === 'github' || service.id === 'railway' ? 'hosting' : 'tools',
      connected: isSet(service.fields[0]?.name),
      href: '/workspace-keys',
    });
  }

  for (const connection of CONNECTIONS) {
    const connected = Boolean(hostingStatuses.find((status) => status.id === connection.id)?.connected);
    const existing = tiles.get(connection.id);

    tiles.set(connection.id, {
      id: connection.id,
      name: connection.label,
      group: 'hosting',
      connected: !connection.comingSoon && (connected || Boolean(existing?.connected)),
      soon: connection.comingSoon || undefined,
      href: '/settings/hosting',
    });
  }

  // Connected first, then the ones you can connect now, then the ones coming soon.
  const rank = (tile: ConnectionTile) => (tile.connected ? 0 : tile.soon ? 2 : 1);

  return [...tiles.values()].sort((a, b) => rank(a) - rank(b));
}
