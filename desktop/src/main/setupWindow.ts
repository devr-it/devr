/*
 * The small local window used for first launch ("welcome"), managing servers ("servers") and confirming a
 * server that arrived through a devr://connect link ("confirm"). It is the only place a server is chosen.
 */
import path from 'node:path';
import { app, BrowserWindow, ipcMain, nativeTheme, type IpcMainInvokeEvent } from 'electron';
import { BRAND } from '../shared/constants';
import { IPC, type SetupMode, type SetupState } from '../shared/ipc';
import { checkServer } from './health';
import type { Settings } from './settings';
import { validateServerUrl } from './url';

export interface SetupCallbacks {
  /** Called after a server is saved and chosen. */
  onConnect(url: string): void;
  onServersChanged(): void;
}

let win: BrowserWindow | null = null;
let mode: SetupMode = 'welcome';
let pendingUrl: string | null = null;

export function openSetupWindow(nextMode: SetupMode, pending: string | null = null): void {
  mode = nextMode;
  pendingUrl = pending;

  if (win && !win.isDestroyed()) {
    win.webContents.reload();
    win.show();
    win.focus();
    return;
  }

  const isMac = process.platform === 'darwin';
  win = new BrowserWindow({
    width: 520,
    height: nextMode === 'welcome' ? 540 : 620,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: BRAND.name,
    backgroundColor: nativeTheme.shouldUseDarkColors ? BRAND.ink : BRAND.paper,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-setup.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });

  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => {
    win = null;
  });

  void win.loadFile(path.join(__dirname, 'welcome', 'index.html'));
}

export function closeSetupWindow(): void {
  if (win && !win.isDestroyed()) {
    win.close();
  }
}

export function registerSetupIpc(settings: Settings, callbacks: SetupCallbacks): void {
  const fromSetup = (event: IpcMainInvokeEvent) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Not allowed.');
    }
  };

  ipcMain.handle(IPC.setup.state, (event): SetupState => {
    fromSetup(event);

    return {
      mode,
      servers: settings.servers.map((s) => ({ ...s, insecure: s.url.startsWith('http:') })),
      current: settings.currentServer,
      pendingUrl,
      platform: process.platform,
      version: app.getVersion(),
    };
  });

  ipcMain.handle(IPC.setup.validate, (event, url: unknown) => {
    fromSetup(event);
    return validateServerUrl(String(url ?? ''));
  });

  ipcMain.handle(IPC.setup.check, (event, url: unknown) => {
    fromSetup(event);
    return checkServer(String(url ?? ''));
  });

  ipcMain.handle(IPC.setup.connect, (event, url: unknown) => {
    fromSetup(event);
    const saved = settings.connect(String(url ?? ''));
    pendingUrl = null;
    callbacks.onServersChanged();
    callbacks.onConnect(saved);
    closeSetupWindow();

    return { ok: true, url: saved };
  });

  ipcMain.handle(IPC.setup.remove, (event, url: unknown) => {
    fromSetup(event);
    const wasCurrent = settings.currentServer === url;
    settings.remove(String(url ?? ''));
    callbacks.onServersChanged();

    if (wasCurrent && settings.currentServer) {
      callbacks.onConnect(settings.currentServer);
    }

    return { ok: true };
  });

  ipcMain.handle(IPC.setup.close, (event) => {
    fromSetup(event);

    // Declining a link on first launch goes back to the welcome screen instead of quitting.
    if (mode === 'confirm' && !settings.currentServer) {
      openSetupWindow('welcome');
      return;
    }

    pendingUrl = null;
    closeSetupWindow();
  });
}
