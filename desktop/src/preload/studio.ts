/*
 * Preload for the Studio view (sandboxed, context-isolated). Exposes window.devrDesktop only when the page is
 * on the server the person chose. The main process checks every call again, so this is the first of two gates.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { IPC, ORIGIN_ARG } from '../shared/ipc';

const allowedOrigin = process.argv.find((arg) => arg.startsWith(ORIGIN_ARG))?.slice(ORIGIN_ARG.length) ?? null;

if (allowedOrigin && window.location.origin === allowedOrigin) {
  contextBridge.exposeInMainWorld('devrDesktop', {
    isDesktop: true,
    platform: process.platform,
    apiVersion: 1,
    pickFolder: () => ipcRenderer.invoke(IPC.folder.pick),
    readFolder: (id: string) => ipcRenderer.invoke(IPC.folder.read, id),
    writeFiles: (id: string, files: { path: string; content: string }[]) =>
      ipcRenderer.invoke(IPC.folder.write, id, files),
    revealInFinder: (id: string) => ipcRenderer.invoke(IPC.folder.reveal, id),
  });
}
