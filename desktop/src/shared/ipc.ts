/** IPC channel names shared by main and preload scripts. */
export const IPC = {
  folder: {
    pick: 'devr:folder:pick',
    read: 'devr:folder:read',
    write: 'devr:folder:write',
    reveal: 'devr:folder:reveal',
  },
  titlebar: {
    openMenu: 'devr:titlebar:menu',
  },
  setup: {
    state: 'devr:setup:state',
    validate: 'devr:setup:validate',
    check: 'devr:setup:check',
    connect: 'devr:setup:connect',
    remove: 'devr:setup:remove',
    close: 'devr:setup:close',
  },
} as const;

/** Passed to the Studio preload through additionalArguments; the bridge only appears on this origin. */
export const ORIGIN_ARG = '--devr-origin=';

export type SetupMode = 'welcome' | 'servers' | 'confirm';

export interface SetupState {
  mode: SetupMode;
  servers: { url: string; name: string; insecure: boolean }[];
  current: string | null;
  /** In confirm mode: the server a devr://connect link asked for. */
  pendingUrl: string | null;
  platform: NodeJS.Platform;
  version: string;
}
