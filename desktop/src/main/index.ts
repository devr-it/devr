/*
 * Devr desktop: app lifecycle, single instance, devr:// links, and wiring of the windows.
 */
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import { BRAND, PROTOCOL } from '../shared/constants';
import { IPC } from '../shared/ipc';
import { registerFolderBridge } from './folderBridge';
import { buildMenu } from './menu';
import { Settings } from './settings';
import { openSetupWindow, registerSetupIpc } from './setupWindow';
import { StudioWindow, installPermissionPolicy } from './studioWindow';
import { checkForUpdatesInteractive, startAutoUpdates } from './updater';
import { findDeepLinkArg, parseDeepLink, validateServerUrl } from './url';

app.setName(BRAND.name);

// Separate profile for testing or running two setups side by side: DEVR_USER_DATA=/some/folder
if (process.env.DEVR_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.DEVR_USER_DATA));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  main();
}

function main(): void {
  let settings: Settings;
  let studio: StudioWindow | null = null;

  const pendingLinks: string[] = [];

  let ready = false;

  registerProtocol();

  // macOS delivers links through open-url, possibly before "ready".
  app.on('open-url', (event, url) => {
    event.preventDefault();
    ready ? handleLink(url) : pendingLinks.push(url);
  });

  // Windows and Linux start a second process with the link in argv; it hands over and exits.
  app.on('second-instance', (_event, argv) => {
    const link = findDeepLinkArg(argv, PROTOCOL);

    if (link) {
      handleLink(link);
    } else {
      focusSomething();
    }
  });

  const initialLink = findDeepLinkArg(process.argv, PROTOCOL);

  if (initialLink) {
    pendingLinks.push(initialLink);
  }

  void app.whenReady().then(() => {
    settings = new Settings(path.join(app.getPath('userData'), 'settings.json'));
    app.setAboutPanelOptions({ applicationName: BRAND.name, applicationVersion: app.getVersion(), copyright: 'Devr' });

    installPermissionPolicy(() => settings.currentServer);
    registerFolderBridge({
      current: () =>
        studio && !studio.window.isDestroyed()
          ? { webContents: studio.webContents, origin: studio.origin, window: studio.window }
          : null,
    });
    registerSetupIpc(settings, {
      onConnect: (url) => showStudio(url),
      onServersChanged: () => refreshMenu(),
    });
    ipcMain.on(IPC.titlebar.openMenu, (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);

      if (win && studio && win === studio.window) {
        Menu.getApplicationMenu()?.popup({ window: win, x: 12, y: 36 });
      }
    });

    refreshMenu();

    if (settings.currentServer) {
      showStudio(settings.currentServer);
    } else {
      openSetupWindow('welcome');
    }

    ready = true;
    pendingLinks.splice(0).forEach(handleLink);
    startAutoUpdates();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      settings.currentServer ? showStudio(settings.currentServer) : openSetupWindow('welcome');
    }
  });

  app.on('window-all-closed', () => {
    // On macOS apps stay in the Dock after their last window closes, once a server is set up.
    if (process.platform !== 'darwin' || !settings?.currentServer) {
      app.quit();
    }
  });

  // Nothing in this app should ever create webviews or attach extra preloads.
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  function showStudio(url: string): void {
    if (studio && !studio.window.isDestroyed()) {
      if (studio.server !== url) {
        studio.switchServer(url);
      }

      studio.focus();
    } else {
      studio = new StudioWindow(url, settings);
      studio.window.on('closed', () => {
        studio = null;
        refreshMenu();
      });
    }

    refreshMenu();
  }

  function refreshMenu(): void {
    buildMenu({
      servers: settings.servers,
      current: studio ? settings.currentServer : null,
      openServers: () => openSetupWindow(settings.currentServer ? 'servers' : 'welcome'),
      switchServer: (url) => {
        settings.connect(url);
        showStudio(url);
      },
      reload: (force) => studio?.reload(force),
      zoom: (direction) => studio?.zoom(direction),
      toggleDevTools: () => studio?.toggleDevTools(),
      back: () => studio?.goBack(),
      forward: () => studio?.goForward(),
      checkForUpdates: () => void checkForUpdatesInteractive(),
    });
  }

  function focusSomething(): void {
    if (studio && !studio.window.isDestroyed()) {
      studio.focus();
    } else if (settings?.currentServer) {
      showStudio(settings.currentServer);
    } else if (settings) {
      openSetupWindow('welcome');
    }
  }

  function handleLink(raw: string): void {
    const link = parseDeepLink(raw, PROTOCOL);

    if (!link) {
      return;
    }

    if (link.kind === 'connect') {
      // Never switch servers silently: the person confirms in the setup window.
      const known = settings.servers.some((s) => s.url === link.url);

      if (known && settings.currentServer === link.url) {
        focusSomething();
      } else {
        openSetupWindow('confirm', validateServerUrl(link.url).ok ? link.url : null);
      }

      return;
    }

    if (!settings.currentServer) {
      openSetupWindow('welcome');
      void dialog.showMessageBox({ type: 'info', message: 'Choose a Devr server first, then open the link again.' });

      return;
    }

    showStudio(settings.currentServer);
    studio?.openPath(link.path);
  }
}

function registerProtocol(): void {
  if (process.defaultApp && process.argv.length >= 2) {
    // Running from source (electron .): register with the script path so links reach this source folder.
    app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1]!)]);
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL);
  }
}
