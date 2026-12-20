import { useEffect, useMemo } from 'react';
import { useMCPStore, type ConnectorId } from '~/lib/stores/integrations/mcp';

/** Connectors the attachment menu can switch on, keyed to the server tool that powers each. */
const CONNECTORS: ReadonlyArray<{ id: ConnectorId; name: string; icon: string; serverTool: string }> = [
  { id: 'browserUseCloud', name: 'Browser Use Cloud', icon: 'i-ph:browser', serverTool: 'browser-use-cloud' },
];

/**
 * The connectors this server can actually run, with their on/off state. A
 * connector that stops being available is switched off, so the request never
 * asks for a tool the server lacks.
 */
export function useComposerConnectors() {
  const serverTools = useMCPStore((state) => state.serverTools);
  const enabled = useMCPStore((state) => state.settings.connectorEnabled);
  const setConnectorEnabled = useMCPStore((state) => state.setConnectorEnabled);

  const available = useMemo(
    () => CONNECTORS.filter((connector) => serverTools[connector.serverTool]?.status === 'available'),
    [serverTools],
  );

  useEffect(() => {
    for (const connector of CONNECTORS) {
      const isAvailable = available.some((item) => item.id === connector.id);

      if (!isAvailable && enabled[connector.id]) {
        setConnectorEnabled(connector.id, false);
      }
    }
  }, [available, enabled, setConnectorEnabled]);

  const connectors = available.map((connector) => ({
    id: connector.id,
    name: connector.name,
    icon: <div className={`${connector.icon} text-lg`} />,
    enabled: enabled[connector.id],
  }));

  return { connectors, setConnectorEnabled };
}
