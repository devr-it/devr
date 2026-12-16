/**
 * Devr desktop identity. There is no built-in server: on first launch the
 * person enters their own Devr address in the welcome window.
 */

export const BRAND = {
  name: 'Devr',
  wordmark: 'devr',
  clay: '#C8471F',
  ink: '#16171D',
  paper: '#F7F4F1',
} as const;

/** Custom URL scheme: devr://open/<path> and devr://connect?url=<server>. */
export const PROTOCOL = 'devr';

/** GitHub releases that electron-updater reads. Keep in sync with electron-builder.config.cjs. */
export const UPDATE_REPO = { owner: 'devr-it', repo: 'devr-desktop' } as const;

/** Height of the draggable strip above the Studio (macOS: room for the traffic lights). */
export const TITLEBAR_HEIGHT = { darwin: 38, other: 40 } as const;
