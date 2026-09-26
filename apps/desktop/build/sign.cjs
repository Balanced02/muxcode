// electron-builder `afterPack`: give the packed .app a valid signature, from a stable identity when this Mac has one (ARCHITECTURE §5.8b),
// and sign the computer helper inside it with the hardened runtime (§5.21).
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
// The order, inside-out (TF 5.17):
//   1. `--deep` over the whole app, because the Electron helpers inside Frameworks/ each carry their own signature and must be
//      re-signed with the outer one. It is deprecated for distribution signing and correct here: MuxCode has no entitlements file and
//      no provisioning profile to preserve. It MUST stay first: a `--deep` pass re-signs Contents/Helpers too and strips the computer
//      helper's hardened runtime (P7).
//   2. Contents/Helpers/muxcode-peercheck: `--options runtime`, identifier app.muxcode.computer.peercheck.
//   3. Contents/Helpers/MuxCode Computer Helper.app: `--options runtime` and build/computer-helper.entitlements (none).
//   4. The app again, WITHOUT --deep, to re-seal it over the helper's new cdhash. (When MuxCode itself gains the hardened runtime or
//      entitlements, they go on this line only.)
//   5. `codesign --verify --deep --strict`, then ASSERT the helper and peercheck still carry the runtime flag, their identifiers, the
//      app's team, and no entitlements: the outer seal records the nested cdhash, but verify still passes after the helper is re-signed
//      WITHOUT the runtime, because its designated requirement is still met (P7). Nothing but this check would notice.
// A build with MUXCODE_SKIP_HELPER=1 has no helper: steps 2–5's helper checks are skipped and the log says so.

const { execFileSync, spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { pickIdentity, describeCode, CS_RUNTIME } = require('./identity.cjs');

const HELPER_APP = 'MuxCode Computer Helper.app';
const HELPER_ID = 'app.muxcode.computer';
const PEERCHECK = 'muxcode-peercheck';
const PEERCHECK_ID = 'app.muxcode.computer.peercheck';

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

exports.assertHelperSignature = assertHelperSignature;
exports.grantsNothing = grantsNothing;

exports.default = async function sign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const identity = pickIdentity();
  const codesign = (...args) => execFileSync('codesign', args, { stdio: 'inherit' });

  // 1. `--timestamp=none`: a secure timestamp is for notarized distribution and needs the network; this build never leaves the Mac.
  codesign('--force', '--deep', '--timestamp=none', '--sign', identity.sign, app);

  const helpers = path.join(app, 'Contents', 'Helpers');
  const helperApp = path.join(helpers, HELPER_APP);
  const peercheck = path.join(helpers, PEERCHECK);
  const withHelper = existsSync(helperApp) && existsSync(peercheck);
  if (withHelper) {
    if (identity.adHoc) {
      console.log("  • WARNING           Computer control needs a Developer ID or Apple Development identity: the helper can't verify MuxCode without a team.");
    }
    // 2–4: inside-out.
    codesign('--force', '--timestamp=none', '--options', 'runtime', '--identifier', PEERCHECK_ID, '--sign', identity.sign, peercheck);
    codesign('--force', '--timestamp=none', '--options', 'runtime', '--entitlements', path.join(__dirname, 'computer-helper.entitlements'),
      '--sign', identity.sign, helperApp);
    codesign('--force', '--timestamp=none', '--sign', identity.sign, app);
  } else {
    console.log("  • computer helper   not in this build (MUXCODE_SKIP_HELPER): Computer control isn't included in this build.");
  }

  // 5. Verified rather than assumed: a signature that does not verify is exactly the state this hook exists to prevent, and it fails
  // silently at runtime — the app launches, and only notifications are missing.
  codesign('--verify', '--deep', '--strict', app);

  const described = describeCode(app);
  if (described.identifier !== context.packager.appInfo.id) {
    throw new Error(`Signing left the identifier as "${described.identifier}", expected "${context.packager.appInfo.id}"`);
  }
  if (withHelper) {
    assertHelperSignature({
      app: described, helper: describeCode(helperApp), peercheck: describeCode(peercheck),
      helperEntitlements: entitlementsXml(helperApp), adHoc: identity.adHoc,
    });
    console.log('  • computer helper   signed inside-out: hardened runtime on the helper and peercheck, same team as the app, no entitlements');
  }
  console.log(`  • signed            identifier=${described.identifier} identity=${identity.kind}`);
};
