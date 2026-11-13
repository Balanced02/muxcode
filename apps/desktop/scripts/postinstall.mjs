// The desktop app's postinstall: `electron-builder install-app-deps`, which rebuilds node-pty against Electron's headers so the
// terminal works in the app.
//
// Skipped on an EAS Build worker (EAS sets EAS_BUILD=true there). EAS installs this whole workspace only to build the phone app
// (apps/mobile/eas.json, docs/REMOTE.md §7 "Building through EAS"): it never runs Electron, and the rebuild would fetch Electron's
// headers and compile native code on a builder for nothing — on Android's Linux builder there is not even a node-pty prebuild to
// start from. npm runs this script twice on an install, once as this workspace's own postinstall and once through the root's, so
// the gate has to live here rather than at the root. Everywhere else this is exactly the command it replaced.

import { spawnSync } from 'node:child_process';

if (['1', 'true'].includes(process.env.EAS_BUILD ?? '')) {
  console.log("postinstall: on EAS Build, skipping the desktop app's Electron rebuild (the phone app does not use it).");
  process.exit(0);
}

// npm puts this workspace's and the root's node_modules/.bin on PATH for a lifecycle script, which is where electron-builder is.
const result = spawnSync('electron-builder', ['install-app-deps'], { stdio: 'inherit' });
if (result.error) {
  console.error(`postinstall: could not run electron-builder: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
