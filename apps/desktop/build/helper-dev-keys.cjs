// The keys the dev computer helper's Info.plist gets beyond the template (ARCHITECTURE §5.21, BUILD-NOTES §12), written by
// scripts/build-computer-helper.mjs and sealed by the helper's signature.
//
// - `MuxDevPeerCDHash`: the dev helper's one peer, this checkout's dev Electron binary, by cdhash.
// - `MuxCaptureTestUntil` (only with `--capture-test`): the deadline, epoch ms, of the dev helper's one full-display capture
//   (`captureDisplayForTest`, the owner's content-protection check). Without it the method does not exist; with it the helper answers
//   ONE capture per launch before that time, to a peer the exec screen passed (HelperCore CaptureTestOptIn; security review CC-SEC-2).

const CAPTURE_TEST_WINDOW_MS = 60 * 60 * 1000;

/** The command line's choice: `--dev` builds the dev helper; `--capture-test` only means something with it. */
function helperBuildArgs(argv) {
  const dev = argv.includes('--dev');
  const captureTest = argv.includes('--capture-test');
  if (captureTest && !dev) {
    return { error: '--capture-test is for the dev helper only: npm run helper:dev -- --capture-test' };
  }
  return { dev, captureTest };
}

/** The extra Info.plist keys of the dev helper, as plist XML lines. */
function devPlistKeys({ cdhash, captureTest, now }) {
  if (!/^[0-9a-f]{40}$/.test(cdhash)) throw new Error(`not a cdhash: ${cdhash}`);
  let keys = `  <key>MuxDevPeerCDHash</key><string>${cdhash}</string>\n`;
  if (captureTest) keys += `  <key>MuxCaptureTestUntil</key><integer>${Math.floor(now + CAPTURE_TEST_WINDOW_MS)}</integer>\n`;
  return keys;
}

module.exports = { CAPTURE_TEST_WINDOW_MS, devPlistKeys, helperBuildArgs };
