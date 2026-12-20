/*
 * The running servers of a project and their addresses, without the
 * runtime, the DOM or a store, so the rules can be tested on their own.
 */

/** One running server of the project. */
export type PreviewInfo = {
  port: number;
  baseUrl: string;

  /** False for a moment while the preview reloads. */
  ready: boolean;
};

export type PortEventType = 'open' | 'close';

/** Hosts of the in-browser runtime look like `<id>.local-credentialless.webcontainer-api.io`. */
const IN_BROWSER_HOST = /^([^.]+)\.local-credentialless\.webcontainer-api\.io$/i;

/**
 * A stable name for the preview served at `url`, shared by every tab that
 * shows it: the leading label of an in-browser runtime host (the name the
 * standalone preview page is opened with), and the full host, port included,
 * of any other address, such as a Devr Sandbox preview. Null for anything
 * that is not an http(s) address.
 */
export function previewIdFromUrl(url: string): string | null {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const inBrowser = IN_BROWSER_HOST.exec(parsed.hostname);

  return inBrowser ? inBrowser[1] : parsed.host || null;
}

/**
 * The previews after the runtime reported `port` opening or closing. A known
 * port keeps its place in the list; a new one is added at the end.
 */
export function applyPortEvent(
  previews: readonly PreviewInfo[],
  port: number,
  type: PortEventType,
  url: string,
): PreviewInfo[] {
  if (type === 'close') {
    return previews.filter((preview) => preview.port !== port);
  }

  const updated: PreviewInfo = { port, ready: true, baseUrl: url };
  const index = previews.findIndex((preview) => preview.port === port);

  if (index === -1) {
    return [...previews, updated];
  }

  return previews.map((preview, at) => (at === index ? updated : preview));
}

/** The previews with every one served under `previewId` marked ready or not. */
export function withReadiness(previews: readonly PreviewInfo[], previewId: string, ready: boolean): PreviewInfo[] {
  return previews.map((preview) =>
    previewIdFromUrl(preview.baseUrl) === previewId && preview.ready !== ready ? { ...preview, ready } : preview,
  );
}

/** The distinct preview names of the list, in order, skipping addresses without one. */
export function previewIds(previews: readonly PreviewInfo[]): string[] {
  const ids = new Set<string>();

  for (const preview of previews) {
    const id = previewIdFromUrl(preview.baseUrl);

    if (id) {
      ids.add(id);
    }
  }

  return [...ids];
}
