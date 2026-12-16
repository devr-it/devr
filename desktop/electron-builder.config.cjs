/*
 * electron-builder configuration for Devr desktop.
 * Signing and notarization switch on only when their secrets are present, so local and CI builds without
 * certificates still work (unsigned).
 *
 *   macOS signing:      CSC_LINK (+ CSC_KEY_PASSWORD), or a "Developer ID Application" identity in the keychain (CSC_NAME)
 *   macOS notarization: APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID
 *                       or APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER
 *   Windows signing:    WIN_CSC_LINK (+ WIN_CSC_KEY_PASSWORD), or CSC_LINK on a Windows runner
 */
const env = process.env;
const macCanSign = Boolean(env.CSC_LINK || env.CSC_NAME);
const macCanNotarize =
  macCanSign &&
  Boolean(
    (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID) ||
      (env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER),
  );

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'it.devr.desktop',
  productName: 'Devr',
  copyright: 'Copyright © Devr contributors',
  directories: { output: 'release', buildResources: 'build-resources' },
  files: ['dist/**/*', 'package.json'],
  asar: true,
  compression: 'normal',
  protocols: [{ name: 'Devr', schemes: ['devr'] }],
  publish: [{ provider: 'github', owner: 'devr-it', repo: 'devr-desktop', releaseType: 'release' }],
  artifactName: '${productName}-${os}-${arch}.${ext}',

  mac: {
    category: 'public.app-category.developer-tools',
    icon: 'build-resources/icon.icns',
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ],
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build-resources/entitlements.mac.plist',
    entitlementsInherit: 'build-resources/entitlements.mac.plist',
    // No certificate: skip signing entirely (electron-builder would otherwise look for one and fail in CI).
    identity: macCanSign ? undefined : null,
    notarize: macCanNotarize,
    extendInfo: {
      NSMicrophoneUsageDescription: 'Devr uses the microphone when you talk to it.',
    },
  },
  dmg: {
    title: '${productName} ${version}',
    iconSize: 96,
    window: { width: 540, height: 380 },
    contents: [
      { x: 150, y: 190, type: 'file' },
      { x: 390, y: 190, type: 'link', path: '/Applications' },
    ],
  },

  win: {
    icon: 'build-resources/icon.ico',
    target: [{ target: 'nsis', arch: ['x64'] }],
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    deleteAppDataOnUninstall: false,
    shortcutName: 'Devr',
  },

  linux: {
    icon: 'build-resources/icon.png',
    category: 'Development',
    target: ['AppImage'],
  },
};
