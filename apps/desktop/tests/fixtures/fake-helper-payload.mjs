// fake-helper-payload.mjs: a stand-in for the signed helper payload build/sign.cjs puts in MuxCode.app (docs/ARCHITECTURE.md §5.21):
// Contents/Resources/computer-helper/{MuxCode Computer Helper.app.zip, manifest.json}. The zip is real (/usr/bin/ditto, as sign.cjs
// makes it, so extraction is tested for real); the bundle inside carries no real signature, only Contents/fake-code.json, which the test
// double of codesign (src/main/computer/installerDeps.ts fakeInstallerDeps) reads:
//   {identifier, team, runtime, valid, version, cdhash}
// Nothing here signs anything or touches a keychain; every path is the caller's temp dir.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The placeholder team both the fake "MuxCode" and its payload are signed with (installerDeps.ts FAKE_SIGNING_TEAM). */
export const FAKE_TEAM = 'ABCDE12345';
export const HELPER_ID = 'app.muxcode.computer';
export const HELPER_APP = 'MuxCode Computer Helper.app';
export const PAYLOAD_ZIP = 'MuxCode Computer Helper.app.zip';
export const PAYLOAD_MANIFEST = 'manifest.json';

/** A stable 40-hex "cdhash" for a label. */
export const cdhashOf = (label) => createHash('sha1').update(String(label)).digest('hex');

/** Writes a fake app bundle whose "signature" is `code` (merged over our helper's, version 0.1.0). Returns the code written. */
export function writeFakeBundle(bundlePath, code = {}) {
  const c = { identifier: HELPER_ID, team: FAKE_TEAM, runtime: true, valid: true, version: '0.1.0', cdhash: cdhashOf('helper 0.1.0'), ...code };
  mkdirSync(path.join(bundlePath, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(path.join(bundlePath, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${c.identifier ?? ''}</string>
<key>CFBundleExecutable</key><string>MuxCodeComputerHelper</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${c.version ?? ''}</string>
<key>LSUIElement</key><true/>
</dict></plist>
`);
  const exe = path.join(bundlePath, 'Contents', 'MacOS', 'MuxCodeComputerHelper');
  writeFileSync(exe, '#!/bin/sh\n# a test stand-in: never run\nexit 0\n');
  chmodSync(exe, 0o755);
  writeFileSync(path.join(bundlePath, 'Contents', 'fake-code.json'), `${JSON.stringify(c)}\n`);
  return c;
}

/**
 * A payload folder as sign.cjs writes it: the zipped bundle (its fake signature `code`) and the manifest, which by default describes
 * that same build; `manifest` overrides what the manifest claims (a payload whose zip is not the manifest's build).
 */
export function makeFakePayload(dir, { code = {}, manifest = {} } = {}) {
  mkdirSync(dir, { recursive: true });
  const stage = mkdtempSync(path.join(os.tmpdir(), 'mcc-payload-'));
  try {
    const bundle = path.join(stage, HELPER_APP);
    const c = writeFakeBundle(bundle, code);
    rmSync(path.join(dir, PAYLOAD_ZIP), { force: true });
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--keepParent', bundle, path.join(dir, PAYLOAD_ZIP)]);
    const m = { identifier: HELPER_ID, version: c.version, cdhash: c.cdhash, bytes: 4_213_000, ...manifest };
    writeFileSync(path.join(dir, PAYLOAD_MANIFEST), `${JSON.stringify(m, null, 2)}\n`);
    return { code: c, manifest: m };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
