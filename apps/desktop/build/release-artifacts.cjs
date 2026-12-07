// electron-builder `afterAllArtifactBuild` for release builds only (electron-builder.release.cjs; docs/RELEASING.md).
//
// build/sign.cjs has already signed, notarized and stapled the app inside the DMG. Here the DMG itself is signed (Developer ID, secure
// timestamp, no hardened runtime: a disk image is not code that runs), notarized and stapled, so Gatekeeper accepts it when it is
// opened from a browser download, and SHA256SUMS.txt is written beside it for the release page. A dry run (MUXCODE_RELEASE_DRY_RUN=1)
// signs and sums but does not notarize.

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { pickIdentity } = require('./identity.cjs');
const release = require('./release.cjs');

/** `sha256  name` lines, as `shasum -a 256 -c` reads them. Pure over its input. */
function sha256Lines(files) {
  return files.map(({ name, bytes }) => `${createHash('sha256').update(bytes).digest('hex')}  ${name}`).join('\n') + '\n';
}

exports.sha256Lines = sha256Lines;

exports.default = async function releaseArtifacts(result) {
  if (!release.isRelease()) throw new Error('release-artifacts.cjs runs only in a release build (MUXCODE_RELEASE=1, `npm run dist:release`)');
  const identity = pickIdentity();
  release.assertReleaseIdentity(identity);

  const dmgs = result.artifactPaths.filter((p) => p.endsWith('.dmg'));
  if (dmgs.length === 0) throw new Error('Release build: electron-builder made no DMG');
  for (const dmg of dmgs) {
    execFileSync('codesign', ['--force', release.timestampFlag(), '--sign', identity.sign, dmg], { stdio: 'inherit' });
    execFileSync('codesign', ['--verify', '--strict', dmg], { stdio: 'inherit' });
    if (release.isDryRun()) {
      console.log(`  • release DRY RUN   ${path.basename(dmg)} signed, not notarized: not for distribution`);
      continue;
    }
    if (!release.signedWithDeveloperId(dmg)) throw new Error(`Release build: ${path.basename(dmg)} is not signed with Developer ID`);
    release.notarizeAndStaple(dmg);
    if (!release.gatekeeperAccepts(dmg)) throw new Error(`Release build: Gatekeeper does not accept ${path.basename(dmg)}`);
    console.log(`  • gatekeeper        accepts ${path.basename(dmg)}`);
  }

  // After stapling: the ticket is part of the DMG's bytes, so the sums cover what people download.
  const sums = path.join(result.outDir, 'SHA256SUMS.txt');
  writeFileSync(sums, sha256Lines(dmgs.map((p) => ({ name: path.basename(p), bytes: readFileSync(p) }))));
  console.log(`  • checksums         ${path.relative(process.cwd(), sums)}`);
  return [sums];
};
