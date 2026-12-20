import { useStore as useAtom } from '@nanostores/react';
import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { toast as notify } from 'react-toastify';
import { CustomConnectorDialog } from '~/components/settings/CustomConnectorDialog';
import {
  focusRing,
  Group,
  inputClass,
  primaryButton,
  quietButton,
  secondaryButton,
  SkeletonRows,
  StatusPill,
} from '~/components/settings/ui';
import { Dialog, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { ServiceLogo } from '~/components/ui/ServiceLogo';
import { Switch } from '~/components/ui/Switch';
import {
  listCustomConnectors,
  removeConnector,
  setConnectorEnabled as setCustomConnectorEnabled,
  type CustomConnectorRow,
} from '~/lib/connectors/custom-connectors';
import { disconnectGitHub, isGitHubConnected } from '~/lib/github/connection';
import { activateConnector, type ConnectorActivationId } from '~/lib/services/connectorActivation';
import type { MCPServerConfig } from '~/lib/services/mcpService';
import { useMCPStore } from '~/lib/stores/integrations/mcp';
import { classNames as cx } from '~/utils/classNames';
import { userMessage } from '~/utils/userMessage';

type McpState = ReturnType<typeof useMCPStore.getState>;

/** One field of the connector store, re-rendering only when that field changes. */
function useMcp<K extends keyof McpState>(field: K): McpState[K] {
  return useMCPStore((store) => store[field]);
}

/**
 * A connector that ships with Devr. The description is the one line under the
 * name (search matches it too); `details` is the settings page behind Details.
 */
type BuiltInEntry = Readonly<Record<'name' | 'description', string> & { icon: ReactNode; details: ComponentType }>;

type BuiltInConnector = BuiltInEntry & { readonly id: ConnectorActivationId };

const CATALOG: Record<ConnectorActivationId, BuiltInEntry> = {
  github: {
    name: 'GitHub',
    description: 'Open and save projects in your GitHub repositories.',
    icon: <ServiceLogo id="github" size="lg" />,
    details: lazy(() => import('~/components/github/GitHubConnector')),
  },
  browserUseCloud: {
    name: 'Browser Use',
    description: 'Let the AI browse websites for you.',
    icon: <ServiceLogo name="Browser Use" fallbackIcon="i-ph:globe-hemisphere-west" size="lg" />,
    details: lazy(() => import('~/components/connectors/BrowserUseConnector')),
  },
};

const BUILT_IN: BuiltInConnector[] = (Object.keys(CATALOG) as ConnectorActivationId[]).map((id) => ({
  id,
  ...CATALOG[id],
}));

/** The text column of a connector row: name and status on top, then whatever follows. */
function RowText(props: { title: string; clip?: boolean; status: ReactNode; children: ReactNode }) {
  return (
    <div className="flex-1 min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cx('text-[14px] font-medium text-devr-elements-textPrimary', props.clip && 'truncate')}>
          {props.title}
        </span>
        {props.status}
      </div>
      {props.children}
    </div>
  );
}

/* ---------- built-in ---------- */

function CredentialDialog({
  connector,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  connector: BuiltInConnector;
  busy: boolean;
  error: string;
  onSubmit(key: string): void;
  onClose(): void;
}) {
  const [key, setKey] = useState('');

  return (
    <DialogRoot open onOpenChange={(open) => !open && onClose()}>
      <Dialog
        onClose={onClose}
        className="w-[min(480px,calc(100vw-2rem))] !rounded-[20px] !bg-devr-elements-background-depth-1 p-6"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(key);
          }}
          noValidate
        >
          <DialogTitle>Turn on {connector.name}</DialogTitle>
          <DialogDescription>Paste the key from your {connector.name} account to connect it.</DialogDescription>
          <label
            htmlFor="builtin-connector-key"
            className="mt-5 block text-[13px] font-medium text-devr-elements-textPrimary"
          >
            {connector.name} key
          </label>
          <input
            id="builtin-connector-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            value={key}
            onChange={(event) => setKey(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'builtin-connector-key-error' : undefined}
            className={cx(inputClass, 'mt-1.5')}
          />
          {error ? (
            <p
              id="builtin-connector-key-error"
              role="alert"
              className="mt-1.5 text-[12.5px] text-red-600 dark:text-red-400"
            >
              {error}
            </p>
          ) : null}
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className={primaryButton} disabled={busy || !key.trim()}>
              {busy ? 'Checking…' : 'Connect'}
            </button>
          </div>
        </form>
      </Dialog>
    </DialogRoot>
  );
}

/** Whether a connector matches the Hub's search box (every word, in its name or description). */
export function matchesConnector(query: string, ...fields: string[]) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = fields.join(' ').toLowerCase();

  return words.every((word) => text.includes(word));
}

function BuiltInConnectors({ onOpen, query }: { onOpen: (connector: BuiltInConnector) => void; query: string }) {
  const enabled = useMCPStore((store) => store.settings.connectorEnabled);
  const ready = useMcp('isInitialized');
  const setConnectorEnabled = useMcp('setConnectorEnabled');
  const githubConnected = useAtom(isGitHubConnected);
  const [busy, setBusy] = useState<ConnectorActivationId | null>(null);
  const [needsKey, setNeedsKey] = useState<{ connector: BuiltInConnector; error: string } | null>(null);

  const turnOn = async (connector: BuiltInConnector, key?: string) => {
    setBusy(connector.id);

    try {
      await activateConnector(connector.id, key);

      if (connector.id !== 'github') {
        setConnectorEnabled(connector.id, true);
      }

      setNeedsKey(null);
      notify.success(`${connector.name} is connected`);
    } catch (error) {
      setNeedsKey({
        connector,
        error: key ? userMessage(error, 'That key did not work. Check it and try again.') : '',
      });
    } finally {
      setBusy(null);
    }
  };

  const shown = BUILT_IN.filter((connector) => matchesConnector(query, connector.name, connector.description));

  if (shown.length === 0) {
    return <p className="px-5 py-4 text-[13px] text-devr-elements-textSecondary">No built-in connector matches.</p>;
  }

  return (
    <>
      <ul>
        {shown.map((connector) => {
          const on = connector.id === 'github' ? githubConnected : Boolean(enabled[connector.id]);

          return (
            <li
              key={connector.id}
              className="flex items-center gap-3 border-b border-devr-elements-borderColor px-5 py-4 last:border-b-0"
            >
              <span className="hidden sm:flex">{connector.icon}</span>
              <RowText
                title={connector.name}
                status={
                  busy === connector.id ? (
                    <StatusPill tone="busy">Connecting</StatusPill>
                  ) : on ? (
                    <StatusPill tone="good">On</StatusPill>
                  ) : null
                }
              >
                <p className="mt-0.5 text-[13px] text-devr-elements-textSecondary">{connector.description}</p>
              </RowText>
              <button type="button" className={quietButton} onClick={() => onOpen(connector)}>
                Details
              </button>
              <Switch
                checked={on}
                disabled={!ready || busy !== null}
                aria-label={`${connector.name} connector`}
                onCheckedChange={(wantOn) => {
                  if (wantOn) {
                    void turnOn(connector);
                  } else if (connector.id === 'github') {
                    disconnectGitHub();
                    notify.info('GitHub disconnected');
                  } else {
                    setConnectorEnabled(connector.id, false);
                    notify.info(`${connector.name} is off`);
                  }
                }}
              />
            </li>
          );
        })}
      </ul>
      {needsKey ? (
        <CredentialDialog
          connector={needsKey.connector}
          busy={busy !== null}
          error={needsKey.error}
          onSubmit={(key) => void turnOn(needsKey.connector, key)}
          onClose={() => {
            if (busy === null) {
              setNeedsKey(null);
            }
          }}
        />
      ) : null}
    </>
  );
}

/* ---------- custom ---------- */

function statusPill(row: CustomConnectorRow) {
  switch (row.status) {
    case 'connected':
      return (
        <StatusPill tone="good">
          Connected · {row.toolCount} {row.toolCount === 1 ? 'tool' : 'tools'}
        </StatusPill>
      );
    case 'unavailable':
      return <StatusPill tone="bad">Can’t connect</StatusPill>;
    case 'checking':
      return <StatusPill tone="busy">Checking</StatusPill>;
    default:
      return <StatusPill tone="neutral">Off</StatusPill>;
  }
}

function CustomConnectors({ query }: { query: string }) {
  const settings = useMcp('settings');
  const serverTools = useMcp('serverTools');
  const isUpdating = useMcp('isUpdatingConfig');
  const isInitialized = useMcp('isInitialized');
  const canEdit = useMcp('canEdit');
  const updateSettings = useMcp('updateSettings');
  const checkServers = useMcp('checkServersAvailabilities');
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState<{ name?: string; config?: MCPServerConfig } | null>(null);

  const all = listCustomConnectors(settings, serverTools, checking);
  const rows = all.filter((row) => matchesConnector(query, row.name, row.address));

  const apply = async (next: typeof settings, success: string, failure: string) => {
    try {
      await updateSettings(next);
      notify.success(success);

      return true;
    } catch {
      notify.error(failure);
      return false;
    }
  };

  const remove = async (row: CustomConnectorRow) => {
    const before = useMCPStore.getState().settings;
    const config = before.mcpConfig.mcpServers[row.name] ?? before.disabledServers[row.name];
    const wasEnabled = row.enabled;

    try {
      await updateSettings(removeConnector(before, row.name));
    } catch {
      notify.error(`${row.name} could not be removed. Try again.`);
      return;
    }

    notify(
      ({ closeToast }) => (
        <div className="flex justify-between items-center gap-3">
          <span>{row.name} removed</span>
          <button
            type="button"
            className="rounded-full px-2 py-1 text-[13px] font-semibold underline-offset-2 hover:underline"
            onClick={() => {
              closeToast?.();

              const current = useMCPStore.getState().settings;

              const restored = wasEnabled
                ? {
                    ...current,
                    mcpConfig: {
                      ...current.mcpConfig,
                      mcpServers: { ...current.mcpConfig.mcpServers, [row.name]: config },
                    },
                  }
                : { ...current, disabledServers: { ...current.disabledServers, [row.name]: config } };

              void apply(restored, `${row.name} restored`, `${row.name} could not be restored.`);
            }}
          >
            Undo
          </button>
        </div>
      ),
      { autoClose: 6000 },
    );
  };

  const refresh = async () => {
    setChecking(true);

    try {
      await checkServers();
    } catch {
      notify.error('Could not check your connectors. Try again in a moment.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <Group
      title="Custom connectors"
      description="Connect any service that offers a remote MCP server, like you would in Claude or ChatGPT."
      action={
        rows.some((row) => row.enabled) ? (
          <button
            type="button"
            className={quietButton}
            onClick={() => void refresh()}
            disabled={checking || isUpdating}
          >
            <span aria-hidden="true" className="i-ph:arrow-clockwise" /> Check again
          </button>
        ) : null
      }
    >
      {rows.length === 0 && all.length > 0 ? (
        <p className="px-5 py-4 text-[13px] text-devr-elements-textSecondary">No custom connector matches.</p>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center px-6 py-10 text-center">
          <span aria-hidden="true" className="i-ph:plugs text-[28px] text-devr-elements-textTertiary" />
          <p className="mt-3 text-[14px] font-medium text-devr-elements-textPrimary">No custom connectors yet</p>
          <p className="mt-1 max-w-[42ch] text-[13px] text-devr-elements-textSecondary">
            Add one with the address the service gives you. The AI can then use its tools while it builds.
          </p>
        </div>
      ) : (
        <ul aria-busy={isUpdating || undefined}>
          {rows.map((row) => (
            <li
              key={row.name}
              className="flex flex-col gap-3 border-b border-devr-elements-borderColor px-5 py-4 last:border-b-0 sm:flex-row sm:items-center"
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <span className="hidden sm:flex">
                  <ServiceLogo name={row.name} url={row.address} fallbackIcon="i-ph:plug" size="lg" />
                </span>
                <RowText title={row.name} clip status={statusPill(row)}>
                  <p className="mt-0.5 truncate text-[13px] text-devr-elements-textSecondary" title={row.address}>
                    {row.address}
                  </p>
                  {row.status === 'unavailable' ? (
                    <p className="mt-0.5 text-[12.5px] text-red-600 dark:text-red-400">
                      Check the address and token, then try again.
                    </p>
                  ) : null}
                </RowText>
              </div>
              <div className={cx('flex items-center gap-1 self-end sm:self-auto', !canEdit && 'hidden')}>
                {row.editable ? (
                  <button
                    type="button"
                    className={quietButton}
                    disabled={isUpdating}
                    aria-label={`Edit ${row.name}`}
                    onClick={() =>
                      setEditing({
                        name: row.name,
                        config: settings.mcpConfig.mcpServers[row.name] ?? settings.disabledServers[row.name],
                      })
                    }
                  >
                    Edit
                  </button>
                ) : null}
                <button
                  type="button"
                  className={quietButton}
                  disabled={isUpdating}
                  aria-label={`Remove ${row.name}`}
                  onClick={() => void remove(row)}
                >
                  Remove
                </button>
                <Switch
                  checked={row.enabled}
                  disabled={!isInitialized || isUpdating}
                  aria-label={`${row.name} connector`}
                  onCheckedChange={(checked) =>
                    void apply(
                      setCustomConnectorEnabled(useMCPStore.getState().settings, row.name, checked),
                      checked ? `${row.name} is on` : `${row.name} is off`,
                      `${row.name} could not be changed. Try again.`,
                    )
                  }
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <div className="border-t border-devr-elements-borderColor px-5 py-3">
          <button
            type="button"
            className={cx(quietButton, '-ml-3')}
            disabled={!isInitialized || isUpdating}
            onClick={() => setEditing({})}
          >
            <span aria-hidden="true" className="i-ph:plus" /> Add custom connector
          </button>
        </div>
      ) : (
        <p className="border-t border-devr-elements-borderColor px-5 py-3 text-[13px] text-devr-elements-textSecondary">
          Custom connectors are shared by everyone in your workspace. Ask a workspace admin to add or change one.
        </p>
      )}
      {editing ? (
        <CustomConnectorDialog
          editingName={editing.name}
          initialConfig={editing.config}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Group>
  );
}

/* ---------- the whole list (the Hub's Connectors tab) ---------- */

/** Built-in and custom connectors: turn them on, add your own, open their settings. */
export function ConnectorsManager({ query = '' }: { query?: string }) {
  const loaded = useMcp('isInitialized');
  const load = useMcp('initialize');
  const [open, setOpen] = useState<BuiltInConnector | null>(null);

  useEffect(() => {
    if (loaded) {
      return;
    }

    load().catch(() => notify.error('Your connectors could not be loaded. Reload the page to try again.'));
  }, [load, loaded]);

  if (open) {
    const Details = open.details;

    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(null)}
          className={cx(
            'mb-4 inline-flex items-center gap-1 rounded-full bg-transparent p-0 text-[14px] font-medium text-devr-elements-textSecondary hover:text-devr-elements-textPrimary',
            focusRing,
          )}
        >
          <span aria-hidden="true" className="i-ph:caret-left" /> All connectors
        </button>
        <Suspense fallback={<SkeletonRows rows={2} />}>
          <Details />
        </Suspense>
      </>
    );
  }

  return (
    <>
      <Group title="Built-in">
        <BuiltInConnectors onOpen={setOpen} query={query} />
      </Group>
      <CustomConnectors query={query} />
    </>
  );
}
