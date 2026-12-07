// electron-builder `afterPack`: give the packed .app a valid signature, from a stable identity when this Mac has one (ARCHITECTURE §5.8b),
// and sign the computer helper with the hardened runtime, then package it INSIDE MuxCode.app as a payload that is never run in place
// (§5.21).
//
// This is not cosmetic, and it is not about Gatekeeper. `mac.identity: null` tells electron-builder to skip signing entirely, which
// leaves the bundle carrying the stock Electron binary's own linker signature. That signature says three wrong things:
//
//   Identifier=Electron        the signing identity is still Electron's, not app.muxcode
//   Info.plist=not bound       the Info.plist — where CFBundleIdentifier lives — is not covered by the signature
//   Sealed Resources=none      ...and neither is anything else, so `codesign --verify` FAILS outright
//
// macOS keys notification permission to the SIGNING IDENTIFIER, and will not register an app whose signature does not verify. So an
// unsigned build cannot deliver a notification at all: `Notification.isSupported()` still answers true, `note.show()` still returns,
// and nothing ever appears — no banner, no sound, no error. The sound preview in Settings dies with it, because a notification's
// sound is played by the notification, so a suppressed banner is a silent one.
//
// WHICH identity matters too. macOS privacy grants (TCC: Documents, Desktop, Downloads…) and keychain item ACLs (safeStorage's
// "MuxCode Safe Storage") are keyed to the code's designated requirement. An ad-hoc signature's requirement is its cdhash, which
// changes with every build — so every rebuild is a new app to macOS, and asks for every folder and the keychain again. A certificate
// identity's requirement names the identifier and the certificate instead, which survive rebuilds: grant once, keep it.
// The identity is picked by build/identity.cjs (shared with the dev computer helper's build). No notarization, and no hardened
// runtime on MuxCode itself — this is a build for the Mac it was built on.
//
// WHERE the helper goes (TF 5.17, measured 2026-09-27): a helper app at MuxCode.app/Contents/Helpers, launched through LaunchServices
// and its own responsible process, still raised the Screen Recording prompt as "MuxCode" — TCC attributes an app nested in another
// app's bundle to the outer app. So the signed helper is shipped as a ZIP in Contents/Resources/computer-helper/ (LaunchServices never
// registers it, nothing runs it there), with manifest.json {identifier, version, cdhash, bytes} beside it, and MuxCode installs it into
// ~/Applications at setup (src/main/computer/helperInstall.ts). The zip keeps the helper's own signature byte for byte, and MuxCode's
// seal covers the zip and the manifest like any resource.
//
// The order (TF 5.17):
//   0. The Electron fuses (build/fuses.cjs): flipped in this packed copy of Electron BEFORE anything is signed, so every signature below
//      covers the flipped framework — RunAsNode, NODE_OPTIONS and --inspect off; asar integrity, app.asar only and cookie encryption on —
//      and read back with @electron/fuses; app.asar's header checked against Info.plist's ElectronAsarIntegrity (with the integrity fuse
//      on, a mismatch stops MuxCode at launch). electron-builder's own `electronFuses` option is NOT used: 26.x flips them after this
//      hook has signed the app, which would break the signature.
//   1. `--deep` over the whole app, because the Electron helpers inside Frameworks/ each carry their own signature and must be
//      re-signed with the outer one. It is deprecated for distribution signing and correct here: MuxCode has no entitlements file and
//      no provisioning profile to preserve. It MUST stay first: a `--deep` pass re-signs Contents/Helpers and strips peercheck's
//      hardened runtime (P7). (It can no longer reach the computer helper at all: that is a zip.)
//   2. Contents/Helpers/muxcode-peercheck: `--options runtime`, identifier app.muxcode.computer.peercheck (it stays in the app: a plain
//      tool main runs, needing no permission).
//   3. The computer helper, BEFORE it is packaged: a staging copy of native/computer-helper/dist/MuxCode Computer Helper.app is signed
//      `--options runtime` with build/computer-helper.entitlements (none), then ASSERTED: identifier, hardened runtime, the app's team,
//      no entitlements, a designated requirement of identifier + team (what keeps a Screen Recording grant across updates), and its
//      version equal to MuxCode's.
//   4. It is zipped (`ditto -c -k --keepParent`) into Contents/Resources/computer-helper/, and manifest.json written beside it.
//   5. The app again, WITHOUT --deep, to seal the payload. (When MuxCode itself gains the hardened runtime or entitlements, they go on
//      this line only.)
//   6. `codesign --verify --deep --strict`, the fuses read back again from the signed app and app.asar checked against Info.plist again
//      (nothing in steps 1-5 may touch either: with the integrity fuse on, a mismatch stops MuxCode at launch), the peercheck
//      assertions (verify alone passes a nested tool re-signed WITHOUT the runtime, P7), NO app left in Contents/Helpers, and the
//      payload unpacked again into a temp folder and verified: signature valid, cdhash = the manifest's, runtime, identifier.
// A build with MUXCODE_SKIP_HELPER=1 (or without a built helper) has neither the payload nor peercheck, and the log says so.
//
// A RELEASE build (MUXCODE_RELEASE=1, `npm run dist:release`; build/release.cjs, docs/RELEASING.md) changes four things on the way:
// it insists on a Developer ID identity; every signature gets a secure timestamp, and the app and its Electron helpers the hardened
// runtime with build/entitlements.mac.plist (on lines 1 and 5); step 1b signs the loose Mach-O files under Contents/Resources that
// --deep does not reach (node-pty's pty.node and spawn-helper); and after step 6 it checks the Claude Code binary is absent, then
// notarizes and staples the app, so the DMG is built around a stapled app.

const { execFileSync, spawnSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pickIdentity, describeCode, teamRequirement, CS_RUNTIME } = require('./identity.cjs');
const { asarHeader, assertAsarIntegrity, checkFuses, closeFuses, describeFuses } = require('./fuses.cjs');
const release = require('./release.cjs');

const HELPER_APP = 'MuxCode Computer Helper.app';
const HELPER_ID = 'app.muxcode.computer';
const PEERCHECK = 'muxcode-peercheck';
const PEERCHECK_ID = 'app.muxcode.computer.peercheck';
// src/main/computer/helperInstall.ts reads these (PAYLOAD_DIR, PAYLOAD_ZIP, PAYLOAD_MANIFEST).
const PAYLOAD_DIR = 'computer-helper';
const PAYLOAD_ZIP = `${HELPER_APP}.zip`;
const PAYLOAD_MANIFEST = 'manifest.json';
/** The unsigned release helper `npm run build:helper` (predist) leaves here. */
const BUILT_HELPER = path.join(__dirname, '..', 'native', 'computer-helper', 'dist', HELPER_APP);

/** The entitlements a signature carries, as `codesign -d --entitlements - --xml` prints them; '' when there are none. */
function entitlementsXml(target) {
  const out = spawnSync('codesign', ['-d', '--entitlements', '-', '--xml', target], { encoding: 'utf8' });
  return `${out.stdout ?? ''}`.trim();
}

/** Whether an entitlements plist grants nothing: absent, or an empty <dict/>. */
function grantsNothing(xml) {
  if (xml === '') return true;
  const body = /<plist[^>]*>([\s\S]*)<\/plist>/.exec(xml)?.[1]?.replace(/\s+/g, '') ?? xml;
  return body === '<dict/>' || body === '<dict></dict>';
}

/**
 * The checks of step 5, on what `codesign` reports (pure, unit-tested). Throws with the first problem. The team ids are compared here
 * and never printed.
 */
function assertHelperSignature({ app, helper, peercheck, helperEntitlements, adHoc }) {
  const problems = [];
  if (helper.identifier !== HELPER_ID) problems.push(`the helper is signed as "${helper.identifier}", expected "${HELPER_ID}"`);
  if (peercheck.identifier !== PEERCHECK_ID) problems.push(`peercheck is signed as "${peercheck.identifier}", expected "${PEERCHECK_ID}"`);
  if (!((helper.flags ?? 0) & CS_RUNTIME)) problems.push('the helper lost the hardened runtime');
  if (!((peercheck.flags ?? 0) & CS_RUNTIME)) problems.push('peercheck lost the hardened runtime');
  if (!adHoc) {
    const team = app.teamIdentifier;
    if (!team || team === 'not set') problems.push('the app has no team');
    else if (helper.teamIdentifier !== team || peercheck.teamIdentifier !== team) problems.push("the helper's team is not the app's");
  }
  if (!grantsNothing(helperEntitlements)) problems.push('the helper carries entitlements');
  if (problems.length) throw new Error(`Computer helper signature: ${problems.join('; ')}`);
}

/**
 * The helper's designated requirement must name its identifier and (for a certificate identity) the team's leaf OU: that is what TCC
 * holds a grant against, so a grant survives every rebuild and update. Pure; `dr` is `codesign -d -r-`'s output. Never prints the team.
 * An ad-hoc signature's requirement is its cdhash alone (`designated => cdhash H"…"`, measured): nothing survives a rebuild there, and
 * computer control cannot work in such a build anyway (no team: the installer refuses it), so the build only warns — it must not fail
 * for a contributor without a certificate.
 */
function assertStableRequirement(dr, adHoc) {
  const line = /designated => (.*)/.exec(dr)?.[1] ?? '';
  if (adHoc) {
    // One cdhash per architecture of the binary (`cdhash H"…" or cdhash H"…"` for a universal one).
    if (!line.includes(`identifier "${HELPER_ID}"`) && !/^cdhash H"[0-9a-f]{40}"(?: or cdhash H"[0-9a-f]{40}")*$/i.test(line.trim())) {
      throw new Error("Computer helper signature: its designated requirement is neither its identifier nor an ad-hoc cdhash");
    }
    return;
  }
  if (!line.includes(`identifier "${HELPER_ID}"`)) throw new Error("Computer helper signature: its designated requirement doesn't name its identifier");
  if (!/certificate leaf\[subject\.OU\]\s*=/.test(line)) {
    throw new Error("Computer helper signature: its designated requirement doesn't name the team, so a Screen Recording grant would not survive an update");
  }
}

/** What main must find beside the payload (helperInstall.ts readManifest). Pure. */
function payloadManifest({ described, version, bytes }) {
  if (!described.cdhash || !/^[0-9a-f]{40}$/i.test(described.cdhash)) throw new Error('Computer helper payload: no cdhash to record');
  return { identifier: described.identifier, version, cdhash: described.cdhash.toLowerCase(), bytes };
}

/** The payload unpacked again must be exactly what the manifest says. Pure; throws with the first problem. */
function assertPayloadRoundTrip({ manifest, unpacked, verified }) {
  const problems = [];
  if (!verified) problems.push("the unpacked helper's signature does not verify");
  if (unpacked.identifier !== HELPER_ID) problems.push(`the unpacked helper is signed as "${unpacked.identifier}"`);
  if (!((unpacked.flags ?? 0) & CS_RUNTIME)) problems.push('the unpacked helper has no hardened runtime');
  if ((unpacked.cdhash ?? '').toLowerCase() !== manifest.cdhash) problems.push("the unpacked helper is not the manifest's build");
  if (problems.length) throw new Error(`Computer helper payload: ${problems.join('; ')}`);
}

/** Bytes on disk of a folder, files only (setup's footnote shows it before the helper is installed). */
function folderBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) total += folderBytes(p);
    else if (entry.isFile()) total += statSync(p).size;
  }
  return total;
}

exports.assertHelperSignature = assertHelperSignature;
exports.grantsNothing = grantsNothing;
exports.assertStableRequirement = assertStableRequirement;
exports.payloadManifest = payloadManifest;
exports.assertPayloadRoundTrip = assertPayloadRoundTrip;
exports.PAYLOAD = { dir: PAYLOAD_DIR, zip: PAYLOAD_ZIP, manifest: PAYLOAD_MANIFEST };

exports.default = async function sign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const identity = pickIdentity();
  const codesign = (...args) => execFileSync('codesign', args, { stdio: 'inherit' });
  const releaseBuild = release.isRelease();
  if (releaseBuild) release.assertReleaseIdentity(identity);
  const timestamp = release.timestampFlag();
  // The hardened runtime for MuxCode itself and its Electron helpers: release builds only (lines 1 and 5).
  const appRuntime = releaseBuild ? ['--options', 'runtime', '--entitlements', release.ENTITLEMENTS] : [];
  const version = context.packager.appInfo.version;

  const helpers = path.join(app, 'Contents', 'Helpers');
  const peercheck = path.join(helpers, PEERCHECK);
  const payloadDir = path.join(app, 'Contents', 'Resources', PAYLOAD_DIR);
  const withHelper = process.env.MUXCODE_SKIP_HELPER !== '1' && existsSync(BUILT_HELPER) && existsSync(peercheck);
  if (!withHelper) {
    // Neither half without the other: a stale peercheck copied by extraFiles goes before anything is sealed.
    rmSync(peercheck, { force: true });
    if (existsSync(helpers) && readdirSync(helpers).length === 0) rmSync(helpers, { recursive: true, force: true });
    console.log("  • computer helper   not in this build (MUXCODE_SKIP_HELPER, or no `npm run build:helper`): Computer control isn't included in this build.");
  }
  // An older layout must never ship: a helper app nested in MuxCode is shown to macOS as MuxCode (TF 5.17).
  if (existsSync(path.join(helpers, HELPER_APP))) rmSync(path.join(helpers, HELPER_APP), { recursive: true, force: true });

  // 0. The fuses, before the first signature (fuses.cjs), and the archive the integrity fuse checks at every launch.
  const wire = await closeFuses(app);
  assertAsarIntegrity(app);
  console.log(`  • electron fuses    ${describeFuses(wire)}`);

  // 1. `--timestamp=none` for a local build: a secure timestamp is for notarized distribution and needs the network, and a local
  // build never leaves the Mac. A release build has both the timestamp and the hardened runtime.
  codesign('--force', '--deep', timestamp, ...appRuntime, '--sign', identity.sign, app);

  // 1b. Release only: the loose Mach-O files among the resources, which --deep does not reach and notarization rejects unsigned.
  if (releaseBuild) {
    const loose = release.looseMachOFiles(path.join(app, 'Contents', 'Resources'));
    for (const file of loose) codesign('--force', timestamp, '--options', 'runtime', '--sign', identity.sign, file);
    console.log(`  • loose binaries    ${loose.length} signed under Contents/Resources (${loose.map((f) => path.basename(f)).join(', ') || 'none'})`);
  }

  const temps = [];
  try {
    if (withHelper) {
      if (identity.adHoc) {
        console.log("  • WARNING           Computer control needs a Developer ID or Apple Development identity: the helper can't verify MuxCode without a team.");
      }
      // 2. peercheck, inside the app.
      codesign('--force', timestamp, '--options', 'runtime', '--identifier', PEERCHECK_ID, '--sign', identity.sign, peercheck);

      // 3. The helper, signed in a staging copy BEFORE it is packaged, and asserted there.
      const stage = mkdtempSync(path.join(os.tmpdir(), 'muxcode-helper-sign-'));
      temps.push(stage);
      const staged = path.join(stage, HELPER_APP);
      execFileSync('ditto', [BUILT_HELPER, staged], { stdio: 'inherit' });
      const signHelper = (...extra) => codesign('--force', timestamp, '--options', 'runtime',
        '--entitlements', path.join(__dirname, 'computer-helper.entitlements'), ...extra, '--sign', identity.sign, staged);
      signHelper();
      // An Apple Development default pins the certificate's name, not the team: sign again naming the team (teamRequirement).
      const first = spawnSync('codesign', ['-d', '-r-', staged], { encoding: 'utf8' });
      const pinned = teamRequirement(`${first.stdout ?? ''}${first.stderr ?? ''}`, describeCode(staged).teamIdentifier);
      if (pinned) signHelper(`-r=${pinned}`);
      codesign('--verify', '--strict', staged);
      const described = describeCode(staged);
      assertHelperSignature({
        app: describeCode(app), helper: described, peercheck: describeCode(peercheck),
        helperEntitlements: entitlementsXml(staged), adHoc: identity.adHoc,
      });
      const dr = spawnSync('codesign', ['-d', '-r-', staged], { encoding: 'utf8' });
      assertStableRequirement(`${dr.stdout ?? ''}${dr.stderr ?? ''}`, identity.adHoc);
      const plistVersion = execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(staged, 'Contents', 'Info.plist')],
        { encoding: 'utf8' }).trim();
      if (plistVersion !== version) throw new Error(`Computer helper payload: the helper is version ${plistVersion}, MuxCode is ${version} (rebuild it)`);

      // 4. Packaged: a zip (never run in place, never registered by LaunchServices) and its manifest.
      mkdirSync(payloadDir, { recursive: true });
      const zip = path.join(payloadDir, PAYLOAD_ZIP);
      rmSync(zip, { force: true });
      execFileSync('ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noqtn', '--keepParent', staged, zip], { stdio: 'inherit' });
      const manifest = payloadManifest({ described, version, bytes: folderBytes(staged) });
      writeFileSync(path.join(payloadDir, PAYLOAD_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
    } else {
      rmSync(payloadDir, { recursive: true, force: true });
    }
    // 5. The app again, without --deep: it seals the payload (and, in a release build, the binaries step 1b re-signed).
    if (withHelper || releaseBuild) codesign('--force', timestamp, ...appRuntime, '--sign', identity.sign, app);

    // 6. Verified rather than assumed: a signature that does not verify is exactly the state this hook exists to prevent, and it fails
    // silently at runtime — the app launches, and only notifications are missing.
    codesign('--verify', '--deep', '--strict', app);
    // The signed framework still carries the flipped wire (signing rewrites only the signature, and nothing may flip it after), and the
    // archive still matches the hash Info.plist carries: steps 1-5 wrote into Contents (signatures, peercheck, the payload), and any of them
    // reaching Resources/app.asar would stop MuxCode at launch ("Integrity check failed", TF 5.17 F5) with a build that verifies.
    await checkFuses(app);
    assertAsarIntegrity(app);
    const described = describeCode(app);
    if (described.identifier !== context.packager.appInfo.id) {
      throw new Error(`Signing left the identifier as "${described.identifier}", expected "${context.packager.appInfo.id}"`);
    }
    if (existsSync(path.join(helpers, HELPER_APP))) throw new Error('A computer helper app is nested in MuxCode.app: macOS would show its prompts as MuxCode');
    if (withHelper) {
      const pc = describeCode(peercheck);
      if (pc.identifier !== PEERCHECK_ID) throw new Error(`Computer helper signature: peercheck is signed as "${pc.identifier}"`);
      if (!((pc.flags ?? 0) & CS_RUNTIME)) throw new Error('Computer helper signature: peercheck lost the hardened runtime');
      // The payload, unpacked again, is exactly the manifest's signed helper.
      const check = mkdtempSync(path.join(os.tmpdir(), 'muxcode-helper-payload-'));
      temps.push(check);
      execFileSync('ditto', ['-x', '-k', '--norsrc', '--noextattr', '--noqtn', path.join(payloadDir, PAYLOAD_ZIP), check], { stdio: 'inherit' });
      const unpacked = path.join(check, HELPER_APP);
      const verified = spawnSync('codesign', ['--verify', '--strict', unpacked]).status === 0;
      const manifest = JSON.parse(readFileSync(path.join(payloadDir, PAYLOAD_MANIFEST), 'utf8'));
      assertPayloadRoundTrip({ manifest, unpacked: describeCode(unpacked), verified });
      console.log(`  • computer helper   signed (hardened runtime, ${identity.adHoc ? 'ad hoc: no team, so computer control is off in this build' : 'same team as the app'}, no entitlements) and packaged: Resources/${PAYLOAD_DIR}/${PAYLOAD_ZIP} ${manifest.version} ${manifest.cdhash.slice(0, 8)}…; setup installs it in ~/Applications`);
    }
    console.log(`  • signed            identifier=${described.identifier} identity=${identity.kind}`);

    // Release only: no Claude Code binary, the hardened runtime and Developer ID on the app, then notarized and stapled before the
    // DMG is built around it (build/release.cjs).
    if (releaseBuild) {
      release.assertNoClaudeBinary(app, asarHeader);
      if (!((described.flags ?? 0) & CS_RUNTIME)) throw new Error('Release build: the app has no hardened runtime');
      for (const file of release.looseMachOFiles(path.join(app, 'Contents', 'Resources'))) {
        const code = describeCode(file);
        if (!code.ok || !((code.flags ?? 0) & CS_RUNTIME)) throw new Error(`Release build: ${path.relative(app, file)} is not signed with the hardened runtime`);
      }
      if (release.isDryRun()) {
        console.log('  • release DRY RUN   not notarized (MUXCODE_RELEASE_DRY_RUN=1): this build is not for distribution');
      } else {
        if (!release.signedWithDeveloperId(app)) throw new Error('Release build: the app is not signed with a Developer ID Application certificate');
        release.notarizeAndStaple(app);
        if (!release.gatekeeperAccepts(app)) throw new Error('Release build: Gatekeeper does not accept the notarized app');
        console.log('  • gatekeeper        accepts the app');
      }
    }
  } finally {
    for (const t of temps) rmSync(t, { recursive: true, force: true });
  }
};
