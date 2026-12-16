/*
 * Auto-update from GitHub releases (see electron-builder.config.cjs "publish"). Only runs in packaged builds.
 * Updates download in the background and install on quit; the person can also restart right away.
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, dialog } from 'electron';
import { autoUpdater } from 'electron-updater';

const SIX_HOURS = 6 * 60 * 60 * 1000;
let started = false;

export function startAutoUpdates(): void {
  // Unpacked test builds (electron-builder --dir) have no update feed file.
  if (!app.isPackaged || started || !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) {
    return;
  }

  started = true;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', (error) => console.warn('[updates]', error?.message ?? error));
  autoUpdater.on('update-downloaded', async (info) => {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      message: `Devr ${info.version} is ready`,
      detail: 'Restart Devr to use the new version. Otherwise it installs the next time you quit.',
    });

    if (response === 0) {
      autoUpdater.quitAndInstall();
    }
  });

  void autoUpdater.checkForUpdates().catch(() => undefined);
  setInterval(() => void autoUpdater.checkForUpdates().catch(() => undefined), SIX_HOURS).unref();
}

/** "Check for Updates…" from the menu: always answers, even when there is nothing new. */
export async function checkForUpdatesInteractive(): Promise<void> {
  if (!app.isPackaged) {
    await dialog.showMessageBox({ type: 'info', message: 'Updates are only available in the installed app.' });
    return;
  }

  try {
    const result = await autoUpdater.checkForUpdates();
    const latest = result?.updateInfo?.version;

    if (!latest || latest === app.getVersion()) {
      await dialog.showMessageBox({ type: 'info', message: 'Devr is up to date.', detail: `Version ${app.getVersion()}` });
    } else {
      await dialog.showMessageBox({
        type: 'info',
        message: `Devr ${latest} is downloading.`,
        detail: 'You will be asked to restart when it is ready.',
      });
    }
  } catch (error) {
    await dialog.showMessageBox({
      type: 'warning',
      message: 'Could not check for updates.',
      detail: (error as Error)?.message ?? String(error),
    });
  }
}
