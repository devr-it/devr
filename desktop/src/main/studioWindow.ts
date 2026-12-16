/*
 * The main window: a thin local title strip (draggable, themed, room for the traffic lights or the Windows
 * caption buttons) with the Studio below it in a WebContentsView. Navigation stays on the chosen server.
 */
import path from 'node:path';
import { BrowserWindow, WebContentsView, nativeTheme, screen, session, shell, type Rectangle } from 'electron';
import { BRAND, TITLEBAR_HEIGHT } from '../shared/constants';
import { ORIGIN_ARG } from '../shared/ipc';
import { revokeAllFolderGrants } from './folderBridge';
import type { Settings, WindowBounds } from './settings';
import { isAllowedInAppNavigation, isSafeExternalUrl, isSameOrigin, originOf, resolveStudioPath } from './url';

const isMac = process.platform === 'darwin';

/** Web permissions the Studio may use, and only on its own origin. Everything else is denied. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen', 'media']);

export class StudioWindow {
  readonly window: BrowserWindow;
  private view: WebContentsView;
  private serverUrl: string;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    serverUrl: string,
    private readonly settings: Settings,
  ) {
    this.serverUrl = serverUrl;
    const { maximized, ...savedRect } = visibleBounds(settings.windowBounds) ?? { width: 1360, height: 880 };
    const dark = nativeTheme.shouldUseDarkColors;

    this.window = new BrowserWindow({
      ...savedRect,
      minWidth: 720,
      minHeight: 480,
      show: false,
      title: BRAND.name,
      backgroundColor: dark ? BRAND.ink : BRAND.paper,
      ...(isMac
        ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 12 } }
        : { titleBarStyle: 'hidden' as const, titleBarOverlay: overlayColors(), autoHideMenuBar: false }),
      webPreferences: {
        preload: path.join(__dirname, 'preload-titlebar.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });

    // The strip is a local page; it never navigates anywhere.
    this.window.webContents.on('will-navigate', (event) => event.preventDefault());
    this.window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    if (maximized) {
      this.window.maximize();
    }

    void this.window.loadFile(path.join(__dirname, 'titlebar', 'index.html'), {
      query: { platform: process.platform, host: hostLabel(serverUrl) },
    });

    this.view = this.createView();
    this.window.contentView.addChildView(this.view);
    this.layout();

    this.window.on('resize', () => this.layout());
    this.window.on('enter-full-screen', () => this.layout());
    this.window.on('leave-full-screen', () => this.layout());
    this.window.on('focus', () => this.view.webContents.focus());
    this.window.once('ready-to-show', () => this.window.show());

    for (const evt of ['resize', 'move'] as const) {
      this.window.on(evt as 'resize', () => this.scheduleSave());
    }

    this.window.on('close', () => this.saveBounds());
    this.window.on('closed', () => {
      revokeAllFolderGrants();
      nativeTheme.off('updated', this.onThemeChanged);
    });

    nativeTheme.on('updated', this.onThemeChanged);
  }

  get webContents() {
    return this.view.webContents;
  }

  get origin(): string {
    return originOf(this.serverUrl) ?? '';
  }

  get server(): string {
    return this.serverUrl;
  }

  /** Points the window at another server. The old page (and its folder access) is discarded. */
  switchServer(serverUrl: string): void {
    revokeAllFolderGrants();
    this.serverUrl = serverUrl;
    const old = this.view;
    this.view = this.createView();
    this.window.contentView.addChildView(this.view);
    this.window.contentView.removeChildView(old);
    old.webContents.close();
    this.layout();
    void this.window.loadFile(path.join(__dirname, 'titlebar', 'index.html'), {
      query: { platform: process.platform, host: hostLabel(serverUrl) },
    });
  }

  /** Opens a Studio path from a devr:// link. */
  openPath(studioPath: string): void {
    const target = resolveStudioPath(this.serverUrl, studioPath);

    if (target) {
      void this.view.webContents.loadURL(target);
    }

    this.focus();
  }

  focus(): void {
    if (this.window.isMinimized()) {
      this.window.restore();
    }

    this.window.show();
    this.window.focus();
  }

  reload(force = false): void {
    const wc = this.view.webContents;
    const url = wc.getURL();

    // After a failed load the view shows the local offline page; "reload" means try the server again.
    if (!url.startsWith('http')) {
      void wc.loadURL(this.serverUrl);
    } else if (force) {
      wc.reloadIgnoringCache();
    } else {
      wc.reload();
    }
  }

  zoom(direction: 'in' | 'out' | 'reset'): void {
    const wc = this.view.webContents;
    const level = direction === 'reset' ? 0 : wc.getZoomLevel() + (direction === 'in' ? 0.5 : -0.5);
    wc.setZoomLevel(Math.max(-3, Math.min(4, level)));
  }

  toggleDevTools(): void {
    this.view.webContents.toggleDevTools();
  }

  goBack(): void {
    if (this.view.webContents.navigationHistory.canGoBack()) {
      this.view.webContents.navigationHistory.goBack();
    }
  }

  goForward(): void {
    if (this.view.webContents.navigationHistory.canGoForward()) {
      this.view.webContents.navigationHistory.goForward();
    }
  }

  private createView(): WebContentsView {
    const serverUrl = this.serverUrl;
    const origin = originOf(serverUrl) ?? '';
    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'preload-studio.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        additionalArguments: [`${ORIGIN_ARG}${origin}`],
        session: session.defaultSession,
      },
    });

    view.setBackgroundColor(nativeTheme.shouldUseDarkColors ? BRAND.ink : BRAND.paper);

    const wc = view.webContents;

    // Links that open a new window always go to the default browser.
    wc.setWindowOpenHandler(({ url }) => {
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url);
      }

      return { action: 'deny' };
    });

    const guard = (event: { preventDefault(): void; url: string; isMainFrame: boolean }) => {
      if (!event.isMainFrame) {
        return;
      }

      if (!isAllowedInAppNavigation(event.url, this.serverUrl)) {
        event.preventDefault();

        if (isSafeExternalUrl(event.url)) {
          void shell.openExternal(event.url);
        }
      }
    };

    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);

    wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      // -3 is ERR_ABORTED (a navigation replaced by another); not an outage.
      if (!isMainFrame || code === -3) {
        return;
      }

      void wc.loadFile(path.join(__dirname, 'offline', 'index.html'), {
        query: { url: this.serverUrl, error: description, failed: url },
      });
    });

    wc.on('page-title-updated', (_event, title) => {
      this.window.setTitle(title || BRAND.name);
    });

    void wc.loadURL(serverUrl);

    return view;
  }

  private layout(): void {
    const [width, height] = this.window.getContentSize();
    const strip = isMac ? (this.window.isFullScreen() ? 0 : TITLEBAR_HEIGHT.darwin) : TITLEBAR_HEIGHT.other;
    this.view.setBounds({ x: 0, y: strip, width, height: Math.max(0, height - strip) });
  }

  private onThemeChanged = (): void => {
    const dark = nativeTheme.shouldUseDarkColors;
    this.window.setBackgroundColor(dark ? BRAND.ink : BRAND.paper);
    this.view.setBackgroundColor(dark ? BRAND.ink : BRAND.paper);

    if (!isMac) {
      this.window.setTitleBarOverlay(overlayColors());
    }
  };

  private scheduleSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }

    this.saveTimer = setTimeout(() => this.saveBounds(), 800);
  }

  private saveBounds(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }

    if (this.window.isDestroyed() || this.window.isFullScreen() || this.window.isMinimized()) {
      return;
    }

    const maximized = this.window.isMaximized();
    const bounds = maximized ? (this.settings.windowBounds ?? this.window.getNormalBounds()) : this.window.getBounds();
    this.settings.setWindowBounds({ ...bounds, maximized });
  }
}

/** Permission policy for the shared session: only the current server, only a short list, microphone only. */
export function installPermissionPolicy(currentServer: () => string | null): void {
  const allowed = (permission: string, requestingUrl: string, mediaTypes?: string[]) => {
    const server = currentServer();

    if (!server || !isSameOrigin(requestingUrl, server) || !ALLOWED_PERMISSIONS.has(permission)) {
      return false;
    }

    if (permission === 'media') {
      return !!mediaTypes && mediaTypes.length > 0 && mediaTypes.every((t) => t === 'audio');
    }

    return true;
  };

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const media = 'mediaTypes' in details ? (details.mediaTypes as string[] | undefined) : undefined;
    callback(allowed(permission, details.requestingUrl, media));
  });

  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    const media = details.mediaType ? [details.mediaType] : undefined;
    return allowed(permission, details.requestingUrl ?? requestingOrigin, media ?? (permission === 'media' ? [] : undefined));
  });
}

function overlayColors() {
  const dark = nativeTheme.shouldUseDarkColors;
  return {
    color: dark ? BRAND.ink : BRAND.paper,
    symbolColor: dark ? BRAND.paper : BRAND.ink,
    height: TITLEBAR_HEIGHT.other,
  };
}

function hostLabel(serverUrl: string): string {
  try {
    const u = new URL(serverUrl);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return serverUrl;
  }
}

/** Restores saved bounds only if they are still on a connected display. */
function visibleBounds(saved: WindowBounds | undefined): (Partial<Rectangle> & { maximized?: boolean }) | null {
  if (!saved) {
    return null;
  }

  if (saved.x === undefined || saved.y === undefined) {
    return { width: saved.width, height: saved.height, maximized: saved.maximized };
  }

  const rect = { x: saved.x, y: saved.y, width: saved.width, height: saved.height };
  const area = screen.getDisplayMatching(rect).workArea;
  const overlaps =
    rect.x < area.x + area.width - 80 && rect.x + rect.width > area.x + 80 && rect.y >= area.y - 10 && rect.y < area.y + area.height - 80;

  return overlaps ? { ...rect, maximized: saved.maximized } : { width: saved.width, height: saved.height, maximized: saved.maximized };
}
