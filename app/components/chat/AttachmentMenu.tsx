import * as Menu from '@radix-ui/react-dropdown-menu';
import type { ReactNode } from 'react';
import type { ConnectorId } from '~/lib/stores/integrations/mcp';

/** One connector row in the "Connectors" submenu. */
type ConnectorRow = { id: ConnectorId; name: string; icon: ReactNode; enabled: boolean };

type Actions = Record<'onAttachFile' | 'onEnhancePrompt' | 'onOpenDesignDialog' | 'onOpenMcpTools', () => void>;

/* Required switches, then the optional state of the prompt enhancer. */
type Flags = Record<'mcpToolsInitialized' | 'webSearchEnabled', boolean> &
  Partial<Record<'enhancingPrompt' | 'isEnhanceDisabled', boolean>>;

type AttachmentMenuProps = Actions &
  Flags & {
    connectors: ConnectorRow[];
    onConnectorEnabledChange(connector: ConnectorId, enabled: boolean): void;
    onWebSearchEnabledChange(enabled: boolean): void;
  };

/** A row in the connectors submenu: web search first, then each connector. */
interface Switch {
  key: string;
  label: string;
  icon: ReactNode;
  on: boolean;
  flip: () => void;
}

const popover =
  'z-[1000] rounded-lg border border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-1 shadow-lg animate-in fade-in-80 zoom-in-95 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2';

const entry =
  'flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-devr-elements-textPrimary outline-none transition-colors hover:bg-devr-elements-background-depth-3 data-[highlighted]:bg-devr-elements-background-depth-3 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50';

const glyph = (icon: string) => <span aria-hidden="true" className={`${icon} text-lg`} />;

/** Green when a connector (or web search) is switched on, red when off. */
const stateDot = (on: boolean) => (
  <span
    role="img"
    aria-label={on ? 'Enabled' : 'Disabled'}
    className={`ml-auto h-2 w-2 rounded-full ${on ? 'bg-green-500' : 'bg-red-500'}`}
  />
);

interface Entry {
  label: string;
  icon: ReactNode;
  run: () => void;
  off?: boolean;
}

/* The composer's "+" button: attach, design palette, prompt help, MCP tools and a connectors submenu. */
export function AttachmentMenu(props: AttachmentMenuProps) {
  const plusLabel = 'Add attachment or connector';
  const spinner = 'i-svg-spinners:90-ring-with-bg animate-spin text-devr-elements-loader-progress';

  const entries: Entry[] = [
    { label: 'Attach image or document (PRD, brief)', icon: glyph('i-ph:paperclip'), run: props.onAttachFile },
    { label: 'Design Palette', icon: glyph('i-ph:palette'), run: props.onOpenDesignDialog },
    {
      label: 'Enhance Prompt',
      icon: glyph(props.enhancingPrompt ? spinner : 'i-ph:magic-wand'),
      run: props.onEnhancePrompt,
      off: props.isEnhanceDisabled ?? false,
    },
    {
      label: 'MCP Tools Available',
      icon: glyph('i-ph:plugs-connected'),
      run: props.onOpenMcpTools,
      off: !props.mcpToolsInitialized,
    },
  ];

  const switches: Switch[] = [
    {
      key: 'web-search',
      label: 'Web Search',
      icon: glyph('i-ph:magnifying-glass'),
      on: props.webSearchEnabled,
      flip: () => props.onWebSearchEnabledChange(!props.webSearchEnabled),
    },
    ...props.connectors.map((row) => ({
      key: row.id,
      label: row.name,
      icon: row.icon,
      on: row.enabled,
      flip: () => props.onConnectorEnabledChange(row.id, !row.enabled),
    })),
  ];

  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <button
          type="button"
          aria-label={plusLabel}
          title={plusLabel}
          className="flex items-center rounded-md bg-transparent p-1 text-devr-elements-item-contentDefault transition-all hover:bg-devr-elements-item-backgroundActive hover:text-devr-elements-item-contentActive focus:outline-none focus:ring-2 focus:ring-devr-elements-focus focus:ring-offset-1"
        >
          <span aria-hidden="true" className="i-ph:plus text-xl" />
        </button>
      </Menu.Trigger>

      <Menu.Portal>
        <Menu.Content
          align="start"
          sideOffset={5}
          className={`${popover} min-w-[200px] data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2`}
        >
          {entries.map((item) => (
            <Menu.Item key={item.label} className={entry} disabled={item.off} onSelect={item.run}>
              {item.icon}
              <span>{item.label}</span>
            </Menu.Item>
          ))}

          <Menu.Separator className="my-1 h-px bg-devr-elements-borderColor" />

          <Menu.Sub>
            <Menu.SubTrigger className={`${entry} justify-between`}>
              <span className="flex items-center gap-2">
                {glyph('i-ph:plug')}
                Connectors
              </span>
              <span aria-hidden="true" className="i-ph:caret-right text-sm" />
            </Menu.SubTrigger>

            <Menu.Portal>
              <Menu.SubContent sideOffset={8} className={`${popover} min-w-[180px]`}>
                {switches.map((row) => (
                  <Menu.Item key={row.key} className={entry} onSelect={row.flip}>
                    {row.icon}
                    <span>{row.label}</span>
                    {stateDot(row.on)}
                  </Menu.Item>
                ))}
              </Menu.SubContent>
            </Menu.Portal>
          </Menu.Sub>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
