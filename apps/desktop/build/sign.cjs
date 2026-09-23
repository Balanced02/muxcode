// electron-builder `afterPack`: give the packed .app a valid signature, from a stable identity when this Mac has one (ARCHITECTURE §5.8b).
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
//
// So: `MUXCODE_SIGN_IDENTITY` when set (any `codesign --sign` value; `-` forces ad-hoc), else this Mac's first valid "Developer ID
// Application" identity, else its first "Apple Development" one, else ad-hoc. Nothing personal is written into the repo: the identity
// is looked up at build time, by its hash. No notarization and no hardened runtime — this is a build for the Mac it was built on.
//
// `--deep` because the Electron helpers inside Frameworks/ each carry their own signature and must be re-signed with the outer one.
// It is deprecated for distribution signing and correct here: there is no entitlements file and no provisioning profile to preserve.

const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');

/** The code-signing identities this Mac has, from `security find-identity` (names and hashes only — never a key). */
function codesigningIdentities() {
  const out = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  if (out.status !== 0) return [];
  return [...`${out.stdout ?? ''}`.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"$/gm)].map((m) => ({ hash: m[1], name: m[2] }));
}

/** What to pass to `codesign --sign`, and how to describe it in the build log (the kind of identity, not whose it is). */
function pickIdentity() {
  const forced = process.env.MUXCODE_SIGN_IDENTITY?.trim();
  if (forced) return { sign: forced, kind: forced === '-' ? 'ad-hoc (MUXCODE_SIGN_IDENTITY)' : 'MUXCODE_SIGN_IDENTITY' };
  const all = codesigningIdentities();
  for (const kind of ['Developer ID Application', 'Apple Development']) {
    const found = all.find((i) => i.name.startsWith(`${kind}:`));
    if (found) return { sign: found.hash, kind };
  }
  return { sign: '-', kind: 'ad-hoc (no signing identity on this Mac: every build asks for folder access again)' };
}

exports.default = async function sign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const identity = pickIdentity();

  // `--timestamp=none`: a secure timestamp is for notarized distribution and needs the network; this build never leaves the Mac.
  execFileSync('codesign', ['--force', '--deep', '--timestamp=none', '--sign', identity.sign, app], { stdio: 'inherit' });
  // Verified rather than assumed: a signature that does not verify is exactly the state this hook exists to prevent, and it fails
  // silently at runtime — the app launches, and only notifications are missing.
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });

  // `codesign -dv` writes its description to STDERR, not stdout, so both are read.
  const described = spawnSync('codesign', ['-dv', app], { encoding: 'utf8' });
  const identifier = /^Identifier=(.*)$/m.exec(`${described.stdout ?? ''}${described.stderr ?? ''}`)?.[1];
  if (identifier !== context.packager.appInfo.id) {
    throw new Error(`Signing left the identifier as "${identifier}", expected "${context.packager.appInfo.id}"`);
  }
  console.log(`  • signed            identifier=${identifier} identity=${identity.kind}`);
};
