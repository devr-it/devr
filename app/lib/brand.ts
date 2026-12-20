/*
 * Product identity. Devr (devr.it): describe an app, and it is built and live.
 * The mark is a lowercase d with a half-lit spark beside it: the idea,
 * a moment before it is built.
 * To rename the product, change these values and grep for the name.
 */
export const BRAND = {
  name: 'Devr',
  domain: 'devr.it',
  url: 'https://devr.it',
  tagline: 'Describe it. Devr builds it.',
  description: 'Describe an app in plain words. Devr designs it, builds it and puts it live, with your whole team.',

  /** Black and white: the mark is an ink tile with a paper d (inverted in dark mode). */
  clay: '#111111',
  clayLight: '#3A3A3C',
  clayDark: '#0B0B0D',
  ink: '#111111',
  paper: '#FFFFFF',
} as const;

/*
 * Public links that only exist once they are published: the source repository
 * (DEVR_SOURCE_URL, e.g. https://github.com/<owner>/<repo>) and the desktop
 * app's releases (DEVR_DESKTOP_RELEASES_URL, e.g. https://github.com/<owner>/<repo>/releases/latest).
 * Until a variable is set, pages leave out what depends on it rather than
 * link to a page that does not exist. Read on the server, sent to the page.
 */

export interface PublicLinks {
  /** Source code, for people who want to run Devr on their own server. */
  source: string | null;

  /** One command that installs and starts Devr with Docker (the repository's install.sh); GitHub repositories only. */
  installCommand: string | null;

  /** Every desktop release. */
  desktopReleases: string | null;

  /** Direct downloads of the newest desktop build (file names carry no version). */
  desktopDownloads: { macArm: string; macIntel: string; windows: string } | null;
}

/** An https address without a trailing slash, or null. */
function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }

  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.username && !url.password ? url.href.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

export function publicLinks(env: unknown): PublicLinks {
  const vars = (env ?? {}) as Record<string, unknown>;
  const source = httpsUrl(vars.DEVR_SOURCE_URL);
  const releases = httpsUrl(vars.DEVR_DESKTOP_RELEASES_URL);
  const github = source?.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)$/);

  return {
    source,
    installCommand: github
      ? `curl -fsSL https://raw.githubusercontent.com/${github[1]}/${github[2]}/main/install.sh | sh`
      : null,
    desktopReleases: releases,
    desktopDownloads: releases
      ? {
          macArm: `${releases}/download/Devr-mac-arm64.dmg`,
          macIntel: `${releases}/download/Devr-mac-x64.dmg`,
          windows: `${releases}/download/Devr-win-x64.exe`,
        }
      : null,
  };
}

export const pageTitle = (page?: string) => (page ? `${page} · ${BRAND.name}` : BRAND.name);

/** The mark as standalone SVG (favicon, app icon, app host pages). */
export function brandMarkSvg(size = 64) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}">
<defs><linearGradient id="devr-clay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${BRAND.clayLight}"/><stop offset="1" stop-color="${BRAND.clayDark}"/></linearGradient></defs>
<rect width="64" height="64" rx="15" fill="url(#devr-clay)"/>
<g fill="#fff"><path fill-rule="evenodd" d="M32 22.5a14.5 14.5 0 1 0 0 29a14.5 14.5 0 1 0 0-29Zm0 7a7.5 7.5 0 1 1 0 15a7.5 7.5 0 1 1 0-15Z"/><rect x="39.5" y="12" width="7" height="39.5" rx="3.5"/><circle cx="19.5" cy="17.5" r="3.5" fill-opacity=".5"/></g>
</svg>`;
}
