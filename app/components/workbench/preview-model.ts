import type { WindowSize } from './preview-window';
import type { PreviewInfo } from '~/lib/stores/preview/previews';
import type { ActionAlert } from '~/types/actions';

/*
 * The preview's decisions, kept free of React and the DOM so they can be
 * tested on their own: which running server to show, where the address bar
 * points, how big a device frame is, and what a blank page tells the chat.
 */

/** Permissions the app inside the preview may ask for. */
export const PREVIEW_SANDBOX =
  'allow-scripts allow-forms allow-popups allow-modals allow-storage-access-by-user-activation allow-same-origin';

export const PREVIEW_ALLOW = [
  'accelerometer',
  'attribution-reporting',
  'autoplay',
  'bluetooth',
  'browsing-topics',
  'camera',
  'ch-device-memory',
  'ch-downlink',
  'ch-dpr',
  'ch-ect',
  'ch-prefers-color-scheme',
  'ch-prefers-reduced-motion',
  'ch-prefers-reduced-transparency',
  'ch-rtt',
  'ch-save-data',
  'ch-ua',
  'ch-ua-arch',
  'ch-ua-bitness',
  'ch-ua-form-factors',
  'ch-ua-full-version',
  'ch-ua-full-version-list',
  'ch-ua-mobile',
  'ch-ua-model',
  'ch-ua-platform',
  'ch-ua-platform-version',
  'ch-ua-wow64',
  'ch-viewport-height',
  'ch-viewport-width',
  'ch-width',
  'clipboard-read',
  'clipboard-write',
  'compute-pressure',
  'cross-origin-isolated',
  'deferred-fetch',
  'deferred-fetch-minimal',
  'display-capture',
  'encrypted-media',
  'fullscreen',
  'gamepad',
  'geolocation',
  'gyroscope',
  'hid',
  'identity-credentials-get',
  'idle-detection',
  'interest-cohort',
  'join-ad-interest-group',
  'keyboard-map',
  'local-fonts',
  'magnetometer',
  'microphone',
  'midi',
  'otp-credentials',
  'payment',
  'picture-in-picture',
  'private-aggregation',
  'private-state-token-issuance',
  'private-state-token-redemption',
  'publickey-credentials-create',
  'publickey-credentials-get',
  'run-ad-auction',
  'screen-wake-lock',
  'serial',
  'shared-storage',
  'shared-storage-select-url',
  'storage-access',
  'sync-xhr',
  'unload',
  'usb',
  'window-management',
  'xr-spatial-tracking',
].join('; ');

/**
 * The server to show. A port the person picked wins while it is still
 * running; otherwise the lowest port (usually the app, not a helper server).
 */
export function choosePreview(previews: readonly PreviewInfo[], pickedPort: number | null): PreviewInfo | undefined {
  if (pickedPort !== null) {
    const picked = previews.find((preview) => preview.port === pickedPort);

    if (picked) {
      return picked;
    }
  }

  let lowest: PreviewInfo | undefined;

  for (const preview of previews) {
    if (!lowest || preview.port < lowest.port) {
      lowest = preview;
    }
  }

  return lowest;
}

/** What was typed in the address bar, as a path that starts with a slash. */
export function normalizePath(typed: string): string {
  const path = typed.trim();

  if (!path) {
    return '/';
  }

  return path.startsWith('/') ? path : `/${path}`;
}

/** The address of `path` on a server, without doubling the slash between them. */
export function joinPreviewUrl(baseUrl: string, path: string): string {
  return baseUrl.replace(/\/+$/, '') + normalizePath(path);
}

const IN_PAGE_HOST = /^https?:\/\/([^.]+)\.local-credentialless\.webcontainer-api\.io/;

/**
 * Where a standalone window should load the preview. An app running inside
 * this page is reached through the Studio's own preview route (it cannot be
 * opened directly); an app in a Devr Sandbox is opened at its own address.
 */
export function standaloneWindowUrl(baseUrl: string): { url: string; name: string } {
  const inPage = baseUrl.match(IN_PAGE_HOST);

  if (inPage) {
    return { url: `/webcontainer/preview/${inPage[1]}`, name: `preview-${inPage[1]}` };
  }

  return { url: baseUrl, name: 'devr-preview' };
}

/** True when the sized-window helper can wrap this preview in a device frame. */
export function canFrameInWindow(baseUrl: string): boolean {
  return IN_PAGE_HOST.test(baseUrl);
}

/** Phones and tablets turn sideways; laptops and monitors do not. */
export function rotates(size: WindowSize): boolean {
  return size.frameType === 'mobile' || size.frameType === 'tablet';
}

/** "390 × 844 (with frame)" for the window menu. */
export function sizeLabel(size: WindowSize, landscape: boolean, withFrame: boolean): string {
  const [width, height] = landscape && rotates(size) ? [size.height, size.width] : [size.width, size.height];
  return `${width} × ${height}${size.hasFrame && withFrame ? ' (with frame)' : ''}`;
}

export interface DeviceFrameGeometry {
  frame: { width: number; height: number; padding: string; radius: number };
  screen: { width: number; height: number };
  notch: { top: string; left: string; transform: string; width: number; height: number };
  homeButton: { bottom: string; right: string; transform: string; width: number; height: number };
}

/** Sizes of the drawn device around the app, matching the sized window's frame. */
export function deviceFrameGeometry(size: WindowSize, landscape: boolean): DeviceFrameGeometry {
  const phone = size.frameType === 'mobile';
  const screen = landscape ? { width: size.height, height: size.width } : { width: size.width, height: size.height };

  const bezel = landscape
    ? { x: phone ? 120 : 60, y: phone ? 80 : 60, padding: phone ? '40px 60px' : '30px 50px' }
    : { x: phone ? 40 : 60, y: phone ? 80 : 100, padding: phone ? '40px 20px' : '50px 30px' };

  const notchLength = phone ? 60 : 80;

  return {
    frame: {
      width: screen.width + bezel.x,
      height: screen.height + bezel.y,
      padding: bezel.padding,
      radius: phone ? 36 : 20,
    },
    screen,
    notch: landscape
      ? { top: '50%', left: '30px', transform: 'translateY(-50%)', width: 8, height: notchLength }
      : { top: '20px', left: '50%', transform: 'translateX(-50%)', width: notchLength, height: 8 },
    homeButton: landscape
      ? { bottom: '50%', right: '30px', transform: 'translateY(50%)', width: 4, height: 40 }
      : { bottom: '15px', right: '50%', transform: 'translateX(50%)', width: 40, height: 4 },
  };
}

/** A device frame reads against either theme: lighter on dark pages, near black on light ones. */
export function frameColor(dark: boolean): string {
  return dark ? '#555' : '#111';
}

export const BLANK_PAGE_TITLE = 'The app shows a blank page';

/**
 * The alert for a page that loaded but drew nothing, or null when it should
 * not be shown: while the AI is still building, or when another alert is up
 * (a build error says more, and the same blank-page alert is already there).
 * A blank page explains more than other preview alerts, so it replaces them.
 */
export function blankPageAlert(
  report: { path?: unknown; problems?: unknown },
  context: { building: boolean; current: ActionAlert | undefined },
): ActionAlert | null {
  const { building, current } = context;

  if (building || (current && (current.source !== 'preview' || current.title === BLANK_PAGE_TITLE))) {
    return null;
  }

  const problems = Array.isArray(report.problems) ? report.problems.map(String).slice(0, 12) : [];
  const path = String(report.path ?? '/');

  const explanation =
    problems.length > 0
      ? `Errors in the page:\n${problems.join('\n')}`
      : 'No error was reported. Check that index.html loads the entry file, the entry file renders the app into the root element, and every imported file and package exists.';

  return {
    type: 'preview',
    title: BLANK_PAGE_TITLE,
    description: problems[0] ?? 'The page loaded but nothing appeared on screen.',
    content: `The preview at ${path} loaded but rendered nothing.\n\n${explanation}`,
    source: 'preview',
  };
}
