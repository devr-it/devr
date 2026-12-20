import { app, Menu, shell, type MenuItemConstructorOptions } from 'electron';
import { BRAND, UPDATE_REPO } from '../shared/constants';
import type { SavedServer } from './settings';

export interface MenuActions {
  servers: readonly SavedServer[];
  current: string | null;
  openServers(): void;
  switchServer(url: string): void;
  reload(force: boolean): void;
  zoom(direction: 'in' | 'out' | 'reset'): void;
  toggleDevTools(): void;
  back(): void;
  forward(): void;
  checkForUpdates(): void;
}

export function buildMenu(actions: MenuActions): void {
  const isMac = process.platform === 'darwin';
  const hasStudio = actions.current !== null;

  const serverItems: MenuItemConstructorOptions[] = [
    ...actions.servers.map<MenuItemConstructorOptions>((s) => ({
      label: s.name,
      type: 'radio',
      checked: s.url === actions.current,
      click: () => actions.switchServer(s.url),
    })),
    ...(actions.servers.length ? [{ type: 'separator' as const }] : []),
    { label: 'Manage Servers…', click: () => actions.openServers() },
  ];

  const settingsItem: MenuItemConstructorOptions = {
    label: isMac ? 'Settings…' : 'Settings',
    accelerator: 'CmdOrCtrl+,',
    click: () => actions.openServers(),
  };

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: BRAND.name,
            submenu: [
              { role: 'about' as const },
              { label: 'Check for Updates…', click: () => actions.checkForUpdates() },
              { type: 'separator' as const },
              settingsItem,
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'Server', submenu: serverItems },
        ...(isMac ? [] : [{ type: 'separator' as const }, settingsItem]),
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Back', accelerator: 'CmdOrCtrl+[', enabled: hasStudio, click: () => actions.back() },
        { label: 'Forward', accelerator: 'CmdOrCtrl+]', enabled: hasStudio, click: () => actions.forward() },
        { type: 'separator' },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', enabled: hasStudio, click: () => actions.reload(false) },
        { label: 'Force Reload', accelerator: 'Shift+CmdOrCtrl+R', enabled: hasStudio, click: () => actions.reload(true) },
        { label: 'Developer Tools', accelerator: isMac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', enabled: hasStudio, click: () => actions.toggleDevTools() },
        { type: 'separator' },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', enabled: hasStudio, click: () => actions.zoom('reset') },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', enabled: hasStudio, click: () => actions.zoom('in') },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true, click: () => actions.zoom('in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', enabled: hasStudio, click: () => actions.zoom('out') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        ...(hasStudio
          ? [{ label: `Open ${BRAND.name} in Browser`, click: () => void shell.openExternal(actions.current!) }]
          : []),
        {
          label: 'Report a Problem…',
          click: () => void shell.openExternal(`https://github.com/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/issues`),
        },
        ...(isMac
          ? []
          : [
              { type: 'separator' as const },
              { label: 'Check for Updates…', click: () => actions.checkForUpdates() },
              { label: `About ${BRAND.name}`, click: () => app.showAboutPanel() },
            ]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
