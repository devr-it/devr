/* Preload for the local title strip: one action, opening the app menu (Windows has no menu bar). */
import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';

contextBridge.exposeInMainWorld('devrTitlebar', {
  openMenu: () => ipcRenderer.send(IPC.titlebar.openMenu),
});
