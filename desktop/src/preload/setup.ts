/* Preload for the local welcome / servers window (file://, sandboxed). */
import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';

contextBridge.exposeInMainWorld('devrSetup', {
  state: () => ipcRenderer.invoke(IPC.setup.state),
  validate: (url: string) => ipcRenderer.invoke(IPC.setup.validate, url),
  check: (url: string) => ipcRenderer.invoke(IPC.setup.check, url),
  connect: (url: string) => ipcRenderer.invoke(IPC.setup.connect, url),
  remove: (url: string) => ipcRenderer.invoke(IPC.setup.remove, url),
  close: () => ipcRenderer.invoke(IPC.setup.close),
});
