# Devr desktop

Devr for macOS and Windows. The Studio runs in its own window, connected to the Devr server
your team runs, and it can open and save folders you pick on your computer.

This folder is a standalone package (its own `package.json`, not part of the Studio build). It is meant to become the
`devr-it/devr-desktop` repository.

## Run and build

Requires Node 22 or later.

```bash
npm install
npm start            # build and open the app from source
npm run typecheck
npm test             # URL rules, path safety, settings
npm run pack         # unpacked app for this machine in release/ (quick packaging check)
npm run dist:mac     # dmg + zip, arm64 and x64
npm run dist:win     # nsis installer, x64
npm run icons        # regenerate build-resources/icon.{png,icns,ico} from assets/logo.svg
```

`DEVR_USER_DATA=/some/folder npm start` runs with a separate profile (useful for testing first launch).

## Layout

```
src/
  main/            Electron main process
    index.ts         lifecycle, single instance, devr:// links
    studioWindow.ts  main window: title strip + Studio view, navigation and permission rules, window state
    setupWindow.ts   welcome, servers and confirm-a-link window
    folderBridge.ts  IPC handlers behind window.devrDesktop
    folderAccess.ts  reading and writing inside a picked folder (no Electron, tested)
    pathSafety.ts    path rules and limits (tested)
    url.ts           server URL, navigation and deep link rules (tested)
    settings.ts      settings.json in the user data folder (tested)
    menu.ts, updater.ts, health.ts
  preload/         sandboxed preloads: studio (the bridge), setup, titlebar
  welcome/         welcome / servers page (HTML + CSS + TS, no framework)
  titlebar/        draggable strip above the Studio
  offline/         shown when the server cannot be reached
  shared/          constants, IPC channel names, design tokens
scripts/           build.mjs (esbuild), icons.mjs (sharp + png2icons)
test/              vitest
```

## Servers

Devr is open source, so any Devr server works.

- Any `https://` address is accepted.
- `http://` is accepted only for this computer and private networks: `localhost`, `*.localhost`, `127.x.x.x`, `::1`,
  `10.x.x.x`, `172.16-31.x.x`, `192.168.x.x` and `*.local`. The app shows that the connection is not encrypted.
- **Check** calls `<server>/api/health`. A Devr server answers `{"status":"healthy"}`. If the answer also has a
  `product` field, it must be `"devr"`. A server is only saved after it passes this check.
- Several servers can be saved. Switch between them from **File › Server**, and add or remove them in **Settings**
  (`Cmd+,` / `Ctrl+,`). Settings live in `settings.json` in the app's user data folder.

There is no built-in server: on first launch people enter their team’s Devr address.

## Links

| Link | What it does |
| --- | --- |
| `devr://open/apps/123?tab=code` | Opens `/apps/123?tab=code` on the current server |
| `devr://apps/123` | Same, short form |
| `devr://connect?url=https://devr.acme.com` | Asks the person to confirm, checks the server, then connects. Never switches silently. |

## Window behavior

- macOS: hidden-inset title bar with the traffic lights over a draggable strip. Windows: the same strip with the
  native caption buttons (`titleBarOverlay`) and a menu button. The strip follows the system light or dark mode.
- Window size and position are remembered.
- The Studio can only navigate within the chosen server's origin, plus the HTTPS sign-in hosts listed in
  `SIGN_IN_HOSTS` (`src/main/url.ts`). Every other link, and every new window, opens in the default browser.
- Web permissions: clipboard, notifications, fullscreen and microphone only, and only for the chosen server.

## Access to your computer: `window.devrDesktop`

The desktop app adds `window.devrDesktop` to Studio pages, so the Studio can offer **Open a folder from my
computer** and **Save to my computer**. It only exists in the desktop app and only on the server the person chose:

```ts
if (window.devrDesktop) {
  // running in Devr desktop
}
```

```ts
interface DevrDesktop {
  isDesktop: true;
  apiVersion: 1;
  platform: 'darwin' | 'win32' | 'linux';

  /** Shows the native folder picker. Resolves to null if the person cancels. */
  pickFolder(): Promise<{ id: string; name: string } | null>;

  /** Text files in the folder, recursively. */
  readFolder(id: string): Promise<{
    name: string;
    files: { path: string; content: string; size: number }[]; // path is relative, with "/" separators
    skipped: { path: string; reason: 'too-large' | 'binary' | 'symlink' | 'limit' | 'unreadable' }[];
    truncated: boolean; // a limit stopped the read early
  }>;

  /** Writes text files inside the folder, creating subfolders. All paths are checked before anything is written. */
  writeFiles(id: string, files: { path: string; content: string }[]): Promise<{ written: string[] }>;

  /** Opens the folder in Finder or Explorer. */
  revealInFinder(id: string): Promise<void>;
}
```

Example:

```ts
const folder = await window.devrDesktop?.pickFolder();
if (folder) {
  const { files } = await window.devrDesktop!.readFolder(folder.id);
  // ... later
  await window.devrDesktop!.writeFiles(folder.id, [{ path: 'src/App.tsx', content: code }]);
}
```

Errors reject the promise with a plain message (for example a path that leaves the folder, or an expired folder id).

### Rules and limits

- Reading skips `node_modules`, `.git`, `.hg`, `.svn`, `.DS_Store`, binary files (NUL bytes in the first 8 KB),
  symbolic links, files over 1 MB, and stops at 5,000 files or 25 MB in total.
- Writing accepts only relative paths: no absolute paths, drive letters, `~`, `..`, NUL bytes, Windows-reserved
  characters, or anything inside `node_modules` / `.git`. Up to 2,000 files and 50 MB per call. It refuses to write
  through a symbolic link or replace one.
- Folder ids are random, last only while the app runs, and belong to the page that picked them. Switching servers or
  closing the window forgets them. Nothing about picked folders is saved.

### Security model

- Studio pages run with `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, no webviews.
- The preload exposes the bridge only when the page's origin is the chosen server's origin (passed from the main
  process). The main process checks again on every call: the caller must be the top frame of the Studio view and on
  the chosen origin, and the folder id must belong to that page.
- The bridge can only reach folders the person picked in the native dialog. There is no arbitrary file access, no
  shell or process execution, and nothing else from Node is exposed.
- Local pages (welcome, title strip, offline) have a strict Content Security Policy and cannot navigate.

## Releases and updates

`electron-updater` checks GitHub releases of `devr-it/devr-desktop` at launch and every six hours, downloads
in the background, and installs on quit (or right away if the person chooses **Restart Now**). **Check for Updates…**
is in the app menu (macOS) or Help menu (Windows).

To release:

1. Set `version` in `package.json`, commit, and push a tag `v<version>`.
2. `.github-workflow-release.yml` (move it to `.github/workflows/release.yml` in the desktop repository) builds macOS
   (dmg + zip, arm64 and x64) and Windows (nsis, x64) and publishes them, with the update feed files, to the release.

### Signing

Configured in `electron-builder.config.cjs`, and switched on only when the secrets exist:

| Platform | Variables |
| --- | --- |
| macOS signing | `CSC_LINK` + `CSC_KEY_PASSWORD` (Developer ID Application .p12), or `CSC_NAME` for a keychain identity |
| macOS notarization | `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`, or `APPLE_API_KEY` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER` |
| Windows signing | `CSC_LINK` + `CSC_KEY_PASSWORD` on the Windows runner (the workflow maps `WIN_CSC_LINK`) |

Unsigned macOS builds open only after right-click › Open (or clearing quarantine), and macOS auto-update requires a
signed app. Unsigned Windows builds show a SmartScreen warning.
