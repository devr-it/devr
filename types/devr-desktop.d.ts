/**
 * The bridge Devr desktop adds to Studio pages (desktop/README.md,
 * "Access to your computer"). It only exists inside the desktop app, on the
 * server the person chose; browsers never have it, so always feature-detect.
 */

interface DevrDesktopFolder {
  /** Random, lasts while the app runs, belongs to the page that picked it. */
  id: string;
  name: string;
}

type DevrDesktopSkipReason = 'too-large' | 'binary' | 'symlink' | 'limit' | 'unreadable';

interface DevrDesktopReadResult {
  name: string;

  /** Text files; path is relative with "/" separators. */
  files: { path: string; content: string; size: number }[];
  skipped: { path: string; reason: DevrDesktopSkipReason }[];

  /** A limit stopped the read early. */
  truncated: boolean;
}

interface DevrDesktop {
  isDesktop: true;
  apiVersion: 1;
  platform: 'darwin' | 'win32' | 'linux';

  /** Shows the native folder picker. Resolves to null if the person cancels. */
  pickFolder(): Promise<DevrDesktopFolder | null>;

  /** Text files in the folder, recursively. */
  readFolder(id: string): Promise<DevrDesktopReadResult>;

  /** Writes text files inside the folder, creating subfolders. All paths are checked before anything is written. */
  writeFiles(id: string, files: { path: string; content: string }[]): Promise<{ written: string[] }>;

  /** Opens the folder in Finder or Explorer. */
  revealInFinder(id: string): Promise<void>;
}

interface Window {
  devrDesktop?: DevrDesktop;
}
