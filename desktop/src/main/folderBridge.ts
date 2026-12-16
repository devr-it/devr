/*
 * Main-process side of window.devrDesktop. Every call is checked here, not only in the preload:
 *  - it must come from the top frame of the Studio view,
 *  - that frame must currently be on the chosen server origin,
 *  - folder ids are random, live only for this run, and belong to the page (webContents + origin) that picked them.
 */
import { randomUUID } from 'node:crypto';
import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { IPC } from '../shared/ipc';
import { readFolderContents, writeFilesInto } from './folderAccess';
import { originOf } from './url';

interface FolderGrant {
  root: string;
  name: string;
  origin: string;
  webContentsId: number;
}

export interface BridgeContext {
  /** The Studio view's webContents and the origin it is allowed to be on, or null when no Studio is open. */
  current(): { webContents: WebContents; origin: string; window: BrowserWindow } | null;
}

const grants = new Map<string, FolderGrant>();

export function revokeAllFolderGrants(): void {
  grants.clear();
}

function authorize(event: IpcMainInvokeEvent, ctx: BridgeContext): { origin: string; window: BrowserWindow; webContents: WebContents } {
  const studio = ctx.current();
  const frame = event.senderFrame;

  if (
    !studio ||
    !frame ||
    event.sender !== studio.webContents ||
    frame !== studio.webContents.mainFrame ||
    originOf(frame.url) !== studio.origin
  ) {
    throw new Error('Not allowed.');
  }

  return studio;
}

function grantFor(event: IpcMainInvokeEvent, ctx: BridgeContext, id: unknown): FolderGrant {
  const { origin } = authorize(event, ctx);
  const grant = typeof id === 'string' ? grants.get(id) : undefined;

  if (!grant || grant.origin !== origin || grant.webContentsId !== event.sender.id) {
    throw new Error('That folder is no longer available. Choose it again.');
  }

  return grant;
}

export function registerFolderBridge(ctx: BridgeContext): void {
  ipcMain.handle(IPC.folder.pick, async (event) => {
    const { origin, window } = authorize(event, ctx);
    const result = await dialog.showOpenDialog(window, {
      title: 'Choose a folder for Devr',
      buttonLabel: 'Choose',
      properties: ['openDirectory', 'createDirectory'],
    });

    if (result.canceled || !result.filePaths[0]) {
      return null;
    }

    const root = result.filePaths[0];
    const id = randomUUID();
    const name = root.split(/[\\/]/).filter(Boolean).pop() ?? root;
    grants.set(id, { root, name, origin, webContentsId: event.sender.id });

    return { id, name };
  });

  ipcMain.handle(IPC.folder.read, async (event, id: unknown) => {
    const grant = grantFor(event, ctx, id);
    return readFolderContents(grant.root);
  });

  ipcMain.handle(IPC.folder.write, async (event, id: unknown, files: unknown) => {
    const grant = grantFor(event, ctx, id);
    return writeFilesInto(grant.root, files);
  });

  ipcMain.handle(IPC.folder.reveal, async (event, id: unknown) => {
    const grant = grantFor(event, ctx, id);
    const error = await shell.openPath(grant.root);

    if (error) {
      throw new Error(error);
    }
  });
}
