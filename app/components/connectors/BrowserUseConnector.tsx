import { useEffect, useId, useState, type FormEvent } from 'react';
import { toast as notify } from 'react-toastify';
import { ConnectorTools } from './ConnectorTools';
import { Group, Row, SectionHeader, inputClass, primaryButton, secondaryButton } from '~/components/settings/ui';
import { confirmAction } from '~/components/ui/ConfirmHost';
import {
  BROWSER_USE_KEYS_PAGE,
  BROWSER_USE_SERVER,
  connectBrowserUse,
  disconnectBrowserUse,
} from '~/lib/connectors/browser-use';
import { useMCPStore as useConnectors } from '~/lib/stores/integrations/mcp';
import { classNames as cx } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

/** Hub → Connectors → Browser Use. */
export default function BrowserUseConnector() {
  const id = useId();
  const loaded = useConnectors((s) => s.isInitialized);
  const load = useConnectors((s) => s.initialize);
  const configured = useConnectors((s) => Boolean(s.settings.mcpConfig.mcpServers[BROWSER_USE_SERVER]));
  const server = useConnectors((s) => s.serverTools[BROWSER_USE_SERVER]);
  const enableConnector = useConnectors((s) => s.setConnectorEnabled);
  const [key, setKey] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (loaded) {
      return;
    }

    load().catch(() => setProblem('Your connectors could not be loaded. Reload the page to try again.'));
  }, [load, loaded]);

  const attach = async () => {
    setProblem('');
    setBusy(true);

    try {
      const tools = await connectBrowserUse(key);
      enableConnector('browserUseCloud', true);
      setKey('');
      notify.success(`Browser Use is connected with ${tools} tools.`);
    } catch (failure) {
      setProblem(userMessage(failure, 'Browser Use did not accept this key.'));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void attach();
  };

  const detach = async () => {
    const sure = await confirmAction({
      title: 'Disconnect Browser Use?',
      description: 'The key is removed from this browser and the AI can no longer use Browser Use.',
      confirmLabel: 'Disconnect',
      destructive: true,
    });

    if (sure) {
      await disconnectBrowserUse();
      notify.info('Browser Use disconnected.');
    }
  };

  return (
    <>
      <SectionHeader
        title="Browser Use"
        description="Hosted browsers the AI can use to visit websites, click through pages and bring back what it finds."
      />

      <Group title="Connection">
        {configured ? (
          <Row
            label={server?.status === 'available' ? 'Connected' : 'Saved, but not reachable'}
            description={
              server?.status === 'unavailable'
                ? server.error
                : 'Your key is saved in this browser with your connectors.'
            }
          >
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => void detach()}>
              Disconnect
            </button>
          </Row>
        ) : null}
        <form noValidate className="px-5 py-4" onSubmit={submit}>
          <label htmlFor={id} className="block text-[13px] font-medium text-devr-elements-textPrimary">
            {configured ? 'Replace the API key' : 'Browser Use API key'}
          </label>
          <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
            <input
              id={id}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="bu_…"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              aria-invalid={problem ? true : undefined}
              aria-describedby={`${id}-help`}
              className={cx(inputClass, 'flex-1')}
            />
            <button type="submit" className={primaryButton} disabled={busy || !loaded || !key.trim()}>
              {busy ? 'Checking…' : 'Connect'}
            </button>
          </div>
          <p id={`${id}-help`} className="mt-1.5 text-[12.5px] text-devr-elements-textSecondary">
            {'The key must be allowed to read and control browsers. Make one in '}
            <a className="underline" href={BROWSER_USE_KEYS_PAGE} rel="noreferrer" target="_blank">
              {'Browser Use settings'}
            </a>
            .
          </p>
          {problem ? (
            <p role="alert" className="mt-1.5 text-[12.5px] text-red-600 dark:text-red-400">
              {problem}
            </p>
          ) : null}
        </form>
      </Group>

      {server ? (
        <section className="mb-8">
          <h2 className="mb-2.5 px-1 text-[15px] font-semibold text-devr-elements-textPrimary">Tools</h2>
          <ConnectorTools name="Browser Use" server={server} />
        </section>
      ) : null}
    </>
  );
}
