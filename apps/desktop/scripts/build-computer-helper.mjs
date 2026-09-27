// Builds MuxCode Computer Helper and muxcode-peercheck from native/computer-helper (docs/ARCHITECTURE.md §5.21, BUILD-NOTES §12).
//
//   npm run build:helper   (predist)  native/computer-helper/dist/MuxCode Computer Helper.app + dist/muxcode-peercheck, NOT signed
//                                     here. electron-builder copies peercheck into MuxCode.app/Contents/Helpers (extraFiles);
//                                     build/sign.cjs signs it there, signs the helper app in a staging copy (hardened runtime), and
//                                     packages it as Contents/Resources/computer-helper/<name>.app.zip + manifest.json — a payload
//                                     setup installs in ~/Applications, never an app nested in MuxCode (TF 5.17).
//   npm run helper:dev                native/computer-helper/dist/dev/MuxCode Computer Helper (Dev).app + dist/dev/muxcode-peercheck:
//                                     bundle id app.muxcode.computer.dev (its own TCC identity), pinned to this checkout's dev Electron
//                                     by cdhash (Info.plist MuxDevPeerCDHash, sealed), and signed here, inside-out. It runs where it
//                                     is built: dist/dev is a plain folder, not inside any app bundle, so macOS names it in its own
//                                     prompts. It screens its peer's launch like the release helper; a peer that fails the screen
//                                     (helper:probe, which runs as node) gets only the methods that need no grant.
//   npm run helper:dev -- --capture-test
//                                     the same, plus captureDisplayForTest for the owner's content-protection check (checklist B3.3):
//                                     one full-display capture per launch, for an hour after this build (MuxCaptureTestUntil, sealed).
//                                     Build it again WITHOUT the flag when the check is done.
//   MUXCODE_SKIP_HELPER=1             builds nothing; the app then says "Computer control isn't included in this build."
//
// Swift comes from `xcrun`, so whichever Xcode `xcode-select` points at builds it (Xcode 27 beta on the machine this was written on).

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { pickIdentity, describeCode, CS_RUNTIME } = require('../build/identity.cjs');
const { devPlistKeys, helperBuildArgs } = require('../build/helper-dev-keys.cjs');

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = path.join(desktop, 'native', 'computer-helper');
const log = (line) => console.log(`  • computer helper   ${line}`);
const args = helperBuildArgs(process.argv.slice(2));
if (args.error) {
  console.error(`  • computer helper   ${args.error}`);
  process.exit(1);
}
const { dev, captureTest } = args;

if (process.env.MUXCODE_SKIP_HELPER === '1') {
  log('skipped (MUXCODE_SKIP_HELPER=1): this build will not include computer control');
  process.exit(0);
}

const version = JSON.parse(readFileSync(path.join(desktop, 'package.json'), 'utf8')).version;
const variant = dev
  ? { bundleId: 'app.muxcode.computer.dev', name: 'MuxCode Computer Helper (Dev)', out: path.join(pkg, 'dist', 'dev'), scratch: 'dev' }
  : { bundleId: 'app.muxcode.computer', name: 'MuxCode Computer Helper', out: path.join(pkg, 'dist'), scratch: 'release' };
const PEERCHECK_ID = 'app.muxcode.computer.peercheck';

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with ${r.status ?? r.signal}`);
}

// 1. Compile. Release and dev use separate scratch dirs so a dev flag never leaks into a release object file.
const swiftArgs = ['build', '-c', 'release', '--arch', 'arm64', '--package-path', pkg, '--scratch-path', path.join(pkg, '.build', variant.scratch),
  ...(dev ? ['-Xswiftc', '-DMUX_DEV'] : [])];
run('xcrun', ['swift', ...swiftArgs]);
const bin = execFileSync('xcrun', ['swift', ...swiftArgs, '--show-bin-path'], { encoding: 'utf8' }).trim();

// 2. Assemble the bundle and the tool.
const app = path.join(variant.out, `${variant.name}.app`);
const peercheck = path.join(variant.out, 'muxcode-peercheck');
rmSync(app, { recursive: true, force: true });
rmSync(peercheck, { force: true });
mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
mkdirSync(path.join(app, 'Contents', 'Resources'), { recursive: true });
copyFileSync(path.join(bin, 'MuxCodeComputerHelper'), path.join(app, 'Contents', 'MacOS', 'MuxCodeComputerHelper'));
chmodSync(path.join(app, 'Contents', 'MacOS', 'MuxCodeComputerHelper'), 0o755);
copyFileSync(path.join(bin, 'muxcode-peercheck'), peercheck);
chmodSync(peercheck, 0o755);

// 3. Info.plist, with MuxCode's version: the release handshake requires an exact match.
let extraKeys = '';
if (dev) {
  // The dev helper accepts exactly one peer: this checkout's dev Electron binary, by cdhash (it is ad-hoc signed: there is no team).
  const electronBinary = require('electron');   // …/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
  const electronApp = path.resolve(electronBinary, '..', '..', '..');
  const cdhash = describeCode(electronApp).cdhash;
  if (!cdhash || !/^[0-9a-f]{40}$/i.test(cdhash)) throw new Error(`Could not read the dev Electron's cdhash (${electronApp})`);
  extraKeys = devPlistKeys({ cdhash: cdhash.toLowerCase(), captureTest, now: Date.now() });
  log(`dev peer: the dev Electron, cdhash ${cdhash.slice(0, 8)}… (rebuild after every Electron update)`);
  if (captureTest) {
    log('CAPTURE TEST: this dev helper answers ONE full-display capture per launch for the next hour (checklist B3.3).');
    log('              Build it again without --capture-test when the check is done, and take its Screen Recording grant away.');
  }
}
const plist = readFileSync(path.join(pkg, 'Resources', 'Info.plist.template'), 'utf8')
  .replaceAll('__BUNDLE_ID__', variant.bundleId)
  .replaceAll('__NAME__', variant.name)
  .replaceAll('__VERSION__', version)
  .replace('__EXTRA_KEYS__', extraKeys);
writeFileSync(path.join(app, 'Contents', 'Info.plist'), plist);
run('plutil', ['-lint', '-s', path.join(app, 'Contents', 'Info.plist')]);

// 4. Resources: MuxCode's own icon (the privacy lists in System Settings show it), and the policy the helper enforces a second time.
copyFileSync(path.join(desktop, 'build', 'icon.icns'), path.join(app, 'Contents', 'Resources', 'AppIcon.icns'));
const policy = execFileSync(process.execPath, ['--import', './tools/ts-aliases.mjs', 'scripts/gen-computer-policy.ts'], { cwd: desktop, encoding: 'utf8' });
JSON.parse(policy);
writeFileSync(path.join(app, 'Contents', 'Resources', 'computer-policy.json'), policy);

// 5. Signing. Release: nothing here, sign.cjs signs and packages it. Dev: inside-out, the tool and then the bundle, each with the
//    hardened runtime and no entitlements, then verified — and the runtime flag asserted, because a later --deep pass would strip it
//    without failing verification (TF 5.17).
if (dev) {
  const identity = pickIdentity();
  if (identity.adHoc) {
    log('WARNING: ad-hoc signature. Computer control needs a Developer ID or Apple Development identity: the helper cannot verify its peer without a team.');
  }
  const entitlements = path.join(desktop, 'build', 'computer-helper.entitlements');
  run('codesign', ['--force', '--timestamp=none', '--options', 'runtime', '--identifier', PEERCHECK_ID, '--sign', identity.sign, peercheck]);
  run('codesign', ['--force', '--timestamp=none', '--options', 'runtime', '--entitlements', entitlements, '--sign', identity.sign, app]);
  run('codesign', ['--verify', '--strict', app]);
  run('codesign', ['--verify', '--strict', peercheck]);
  for (const [target, id] of [[app, variant.bundleId], [peercheck, PEERCHECK_ID]]) {
    const d = describeCode(target);
    if (d.identifier !== id) throw new Error(`${path.basename(target)} is signed as "${d.identifier}", expected "${id}"`);
    if (!((d.flags ?? 0) & CS_RUNTIME)) throw new Error(`${path.basename(target)} lost the hardened runtime`);
  }
  log(`signed (dev)       identity=${identity.kind}, hardened runtime on the helper and peercheck`);
} else {
  log('built (release), unsigned: build/sign.cjs signs it and packages it as MuxCode.app\'s payload');
}
log(`${path.relative(desktop, app)} ${version}`);
if (!existsSync(peercheck)) throw new Error('muxcode-peercheck is missing');
