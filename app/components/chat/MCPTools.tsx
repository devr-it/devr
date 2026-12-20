import { useEffect, useState, type ReactNode } from 'react';
import { ConnectorTools } from '~/components/connectors/ConnectorTools';
import { secondaryButton } from '~/components/settings/ui';
import * as Modal from '~/components/ui/Dialog';
import type { MCPServer } from '~/lib/services/mcpService';
import { useMCPStore } from '~/lib/stores/integrations/mcp';
import { userMessage } from '~/utils/userMessage';

interface McpToolsProps {
  open: boolean;
  onOpenChange(open: boolean): void;
}

const quietLine = 'py-6 text-center text-[13px] text-devr-elements-textSecondary';

function describeFailure(failure: unknown) {
  return userMessage(failure, 'The check did not finish.');
}

/** The connector list, or a loading / empty notice in its place. */
function ConnectorList({ ready, servers }: { ready: boolean; servers: [string, MCPServer][] }): ReactNode {
  if (!ready) {
    return <p className={quietLine}>Loading…</p>;
  }

  if (servers.length === 0) {
    return (
      <p className={quietLine}>
        No connectors yet. Add them in{' '}
        <a href="/hub?tab=connectors" className="text-accent-600 underline dark:text-accent-400">
          Hub → Connectors
        </a>
        .
      </p>
    );
  }

  return servers.map(([name, server]) => <ConnectorTools key={name} name={name} server={server} />);
}

/** From the chat's + menu: what the connected services let the AI do, with a switch per tool. */
export function McpTools({ open, onOpenChange }: McpToolsProps) {
  // One selector per field keeps each subscription to a stable value.
  const mcp = {
    ready: useMCPStore((store) => store.isInitialized),
    tools: useMCPStore((store) => store.serverTools),
    load: useMCPStore((store) => store.initialize),
    recheck: useMCPStore((store) => store.checkServersAvailabilities),
  };

  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (mcp.ready) {
      return;
    }

    mcp.load().catch(() => setProblem('Your connectors could not be loaded.'));
  }, [mcp.ready, mcp.load]);

  const servers = Object.entries(mcp.tools);
  const close = () => onOpenChange(false);

  async function runCheck() {
    setProblem('');
    setBusy(true);

    try {
      await mcp.recheck();
    } catch (failure) {
      setProblem(describeFailure(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal.DialogRoot open={open} onOpenChange={onOpenChange}>
      {open && (
        <Modal.Dialog
          onClose={close}
          className="w-[min(640px,calc(100vw-2rem))] !rounded-[20px] !bg-devr-elements-background-depth-1 p-6"
        >
          <Modal.DialogTitle>Connector tools</Modal.DialogTitle>
          <Modal.DialogDescription>
            What your connectors let the AI do in this project. Switch off a tool to keep the AI from using it.
          </Modal.DialogDescription>

          <section className="mt-5 flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
            <ConnectorList ready={mcp.ready} servers={servers} />
            {problem && (
              <p role="alert" className="text-[12.5px] text-red-600 dark:text-red-400">
                {problem}
              </p>
            )}
          </section>

          <footer className="mt-5 flex justify-end gap-2">
            {servers.length > 0 && (
              <button type="button" className={secondaryButton} disabled={busy} onClick={() => void runCheck()}>
                {busy ? 'Checking…' : 'Check again'}
              </button>
            )}
            <button type="button" className={secondaryButton} onClick={close}>
              Close
            </button>
          </footer>
        </Modal.Dialog>
      )}
    </Modal.DialogRoot>
  );
}
