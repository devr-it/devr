// @unocss-include
import { canFrameInWindow, deviceFrameGeometry, PREVIEW_SANDBOX, rotates, standaloneWindowUrl } from './preview-model';

/*
 * Device sizes the preview can be shown at, and the popup window that shows
 * an in-page app at one of them, optionally drawn inside a device frame.
 */

export type FrameType = 'mobile' | 'tablet' | 'laptop' | 'desktop';

/** A size the preview can take: a named device with its icon, screen size and (optionally) frame kind. */
export type WindowSize = {
  name: string;
  icon: string;

  /** Screen size in CSS pixels, held upright. */
  width: number;
  height: number;

  /** Whether the popup draws the device around the app, and which kind. */
  hasFrame?: boolean;
  frameType?: FrameType;
};

/** Each device family with its toolbar icon and members as [name, width, height] in portrait. */
const DEVICE_FAMILIES: Array<[FrameType, string, Array<[string, number, number]>]> = [
  [
    'mobile',
    'i-ph:device-mobile',
    [
      ['iPhone SE', 375, 667],
      ['iPhone 12/13', 390, 844],
      ['iPhone 12/13 Pro Max', 428, 926],
    ],
  ],
  [
    'tablet',
    'i-ph:device-tablet',
    [
      ['iPad Mini', 768, 1024],
      ['iPad Air', 820, 1180],
      ['iPad Pro 11"', 834, 1194],
      ['iPad Pro 12.9"', 1024, 1366],
    ],
  ],
  [
    'laptop',
    'i-ph:laptop',
    [
      ['Small Laptop', 1280, 800],
      ['Laptop', 1366, 768],
      ['Large Laptop', 1440, 900],
    ],
  ],
  [
    'desktop',
    'i-ph:monitor',
    [
      ['Desktop', 1920, 1080],
      ['4K Display', 3840, 2160],
    ],
  ],
];

export const WINDOW_SIZES: WindowSize[] = DEVICE_FAMILIES.flatMap(([frameType, icon, members]) =>
  members.map(([name, width, height]) => ({ name, width, height, icon, hasFrame: true, frameType })),
);

/** Room the popup's own title bar takes above the drawn device. */
const TITLE_ROOM = 40;

const WINDOW_FEATURES = 'menubar=no,toolbar=no,location=no,status=no';

/** Numeric character references for the five characters that matter in HTML text and attributes. */
const htmlText = (raw: string) => raw.replace(/[&<>"']/g, (special) => `&#${special.charCodeAt(0)};`);

/** Only a plain colour value may reach the popup's stylesheet. */
function safeColor(color: string): string {
  return /^[#\w(),.%\s-]+$/.test(color) ? color : '#111';
}

/**
 * The page written into a framed popup: the device drawn in CSS, with the
 * preview route loaded in an iframe the size of the device's screen.
 */
export function framedPreviewHtml(options: {
  size: WindowSize;
  landscape: boolean;
  previewUrl: string;
  frameColor: string;
}): string {
  const { size, landscape, previewUrl, frameColor } = options;
  const shape = deviceFrameGeometry(size, landscape);
  const orientation = landscape ? 'Landscape' : 'Portrait';
  const title = htmlText(size.name);

  const css = [
    'html, body { margin: 0; height: 100%; }',
    'body { display: flex; align-items: center; justify-content: center; overflow: hidden; background: #f0f0f0;',
    '  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }',
    '.device { position: relative; }',
    '.label { position: absolute; top: -30px; left: 0; right: 0; text-align: center; font-size: 14px; color: #333; }',
    `.shell { position: relative; overflow: hidden; padding: ${shape.frame.padding};`,
    `  border-radius: ${shape.frame.radius}px; background: ${safeColor(frameColor)}; box-shadow: 0 10px 30px rgba(0,0,0,.2); }`,
    `.shell::before, .shell::after { content: ''; position: absolute; z-index: 2; background: #333; }`,
    `.shell::before { top: ${shape.notch.top}; left: ${shape.notch.left}; transform: ${shape.notch.transform};`,
    `  width: ${shape.notch.width}px; height: ${shape.notch.height}px; border-radius: 4px; }`,
    `.shell::after { bottom: ${shape.homeButton.bottom}; right: ${shape.homeButton.right};`,
    `  transform: ${shape.homeButton.transform}; width: ${shape.homeButton.width}px;`,
    `  height: ${shape.homeButton.height}px; border-radius: 50%; }`,
    `iframe { display: block; border: 0; background: #fff; width: ${shape.screen.width}px; height: ${shape.screen.height}px; }`,
  ].join('\n');

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${title} Preview</title>
<style>
${css}
</style>
</head>
<body>
<div class="device">
<div class="label">${title} (${orientation})</div>
<div class="shell">
<iframe src="${htmlText(previewUrl)}" sandbox="${PREVIEW_SANDBOX}" allow="cross-origin-isolated"></iframe>
</div>
</div>
</body>
</html>`;
}

/**
 * Opens an app running in this page in a popup sized like `size`. Only
 * in-page apps can be opened this way (they are reached through the preview
 * route); anything else is ignored with a warning.
 */
export type PreviewWindowRequest = {
  /** The preview address; nothing opens without one. */
  baseUrl: string | undefined;
  size: WindowSize;
  landscape: boolean;

  /** Draw the device around the app (only for sizes that have a frame). */
  framed: boolean;

  /** Read when the popup is written, so it matches the current theme. */
  frameColor: () => string;
};

export function openPreviewWindow({ baseUrl, size, landscape, framed, frameColor }: PreviewWindowRequest) {
  if (!baseUrl) {
    return;
  }

  if (!canFrameInWindow(baseUrl)) {
    console.warn('[Preview] Not an in-page preview address:', baseUrl);
    return;
  }

  const { url: previewUrl } = standaloneWindowUrl(baseUrl);
  const turned = landscape && rotates(size);

  if (!framed || !size.hasFrame) {
    const width = turned ? size.height : size.width;
    const height = turned ? size.width : size.height;
    window.open(previewUrl, '_blank', `width=${width},height=${height},${WINDOW_FEATURES}`)?.focus();

    return;
  }

  const shape = deviceFrameGeometry(size, turned);

  const popup = window.open(
    '',
    '_blank',
    `width=${shape.frame.width},height=${shape.frame.height + TITLE_ROOM},${WINDOW_FEATURES}`,
  );

  if (!popup) {
    console.error('[Preview] The browser blocked the preview window');
    return;
  }

  popup.document.open();
  popup.document.write(framedPreviewHtml({ size, landscape: turned, previewUrl, frameColor: frameColor() }));
  popup.document.close();
}

/**
 * Opens the app in a popup sized like `size`, whatever kind of address it
 * has: in-page apps go through openPreviewWindow (optionally framed); a
 * sandbox app opens at `pageUrl` (the page currently shown) in a bare window.
 */
export function openAtSize(request: PreviewWindowRequest & { pageUrl?: string }) {
  const { baseUrl, size } = request;

  if (!baseUrl) {
    return;
  }

  if (canFrameInWindow(baseUrl)) {
    openPreviewWindow(request);
    return;
  }

  const sideways = request.landscape && rotates(size);
  const [width, height] = sideways ? [size.height, size.width] : [size.width, size.height];
  window.open(request.pageUrl ?? baseUrl, '_blank', `width=${width},height=${height},${WINDOW_FEATURES}`)?.focus();
}
