// MuxCode's Electron fuses (ARCHITECTURE §5.21, TF 5.17, BUILD-NOTES §12). build/sign.cjs flips them in the PACKED copy of Electron
// before it signs anything, so every signature covers the flipped framework, and reads them back with @electron/fuses twice: right
// after the flip, and after the last signature. A fuse in the wrong state fails the build.
//
// Why. Stock Electron 44 ships with RunAsNode, NODE_OPTIONS and the --inspect flags on. With them on, any program on the Mac can start
// MuxCode's own binary as plain Node (`ELECTRON_RUN_AS_NODE=1 MuxCode -e …`), preload its code into it (`NODE_OPTIONS=--require …`),
// or open a debugger in it (`--inspect…` at launch, or SIGUSR1 to the running main), and so run its own code AS MuxCode, with MuxCode's
// folder access and keychain items and its standing with the computer helper (designs/exports/research-2026-09-26/computer.md §2.4).
//
//   RunAsNode                               off   ELECTRON_RUN_AS_NODE is ignored: the binary only ever runs MuxCode
//   EnableCookieEncryption                  on    the cookie store on disk is encrypted with the key safeStorage already keeps in the
//                                                 login keychain ("MuxCode Safe Storage"). MuxCode keeps no cookie it must read back
//                                                 (the renderer is file://, the page-snapshot partition is in memory, the agent browser
//                                                 is Chrome's own profile), and Chromium still reads a cookie written before as plain text
//   EnableNodeOptionsEnvironmentVariable    off   NODE_OPTIONS is ignored
//   EnableNodeCliInspectArguments           off   --inspect* / --inspect-brk* are ignored, and SIGUSR1 no longer opens the inspector
//   EnableEmbeddedAsarIntegrityValidation   on    app.asar's header must hash to Info.plist's ElectronAsarIntegrity (electron-builder
//                                                 writes it; assertAsarIntegrity checks it here, because a mismatch stops MuxCode at launch)
//   OnlyLoadAppFromAsar                     on    the app is loaded from app.asar only, never from a Resources/app folder beside it
//
// Left as Electron ships them, and checked so an Electron update that changes them is noticed:
//   LoadBrowserProcessSpecificV8Snapshot    off
//   GrantFileProtocolExtraPrivileges        on    the renderer is loaded from file:// (loadFile) and fetches its own assets there
// Fuses newer than @electron/fuses 1.8 knows are not touched (Electron 44's wire has 9; the 9th, WasmTrapHandlers, stays on).
//
// The dev and E2E Electron (node_modules/electron) is never flipped: Playwright drives E2E through its inspector, and `npm run
// helper:probe`, `check:native` and `check:terminal` run it as Node. Nothing in the packaged app runs itself as Node: the CLI, node-pty's
// spawn-helper, peercheck and the helper are native binaries, and no production path sets ELECTRON_RUN_AS_NODE, NODE_OPTIONS or --inspect.
// What no fuse covers (--remote-debugging-*, --js-flags, Chromium's child launchers, DYLD_*), a packaged main refuses at launch, and it
// ignores SIGUSR1, whose default action would end it once NodeCliInspect is off (src/main/launchGuard.ts, TF 5.17 F8-F9).

const { createHash } = require('node:crypto');
const { closeSync, existsSync, openSync, readSync, readdirSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

/** What MuxCode ships with. `flip`: set by sign.cjs; otherwise only checked (left as Electron ships it). Names are FuseV1Options'. */
const EXPECTED_FUSES = Object.freeze([
  { name: 'RunAsNode', enabled: false, flip: true },
  { name: 'EnableCookieEncryption', enabled: true, flip: true },
  { name: 'EnableNodeOptionsEnvironmentVariable', enabled: false, flip: true },
  { name: 'EnableNodeCliInspectArguments', enabled: false, flip: true },
  { name: 'EnableEmbeddedAsarIntegrityValidation', enabled: true, flip: true },
  { name: 'OnlyLoadAppFromAsar', enabled: true, flip: true },
  { name: 'LoadBrowserProcessSpecificV8Snapshot', enabled: false, flip: false },
  { name: 'GrantFileProtocolExtraPrivileges', enabled: true, flip: false },
]);

/** The wire's bytes (@electron/fuses FuseState): '0' disabled, '1' enabled, 'r' removed by Electron (the feature is gone). */
const DISABLED = 0x30;
const ENABLED = 0x31;
const REMOVED = 0x72;

/** The flip config for @electron/fuses' flipFuses: only the fuses sign.cjs sets, so nothing else in the wire changes. */
function fuseConfig(lib = require('@electron/fuses')) {
  const config = { version: lib.FuseVersion.V1 };
  for (const f of EXPECTED_FUSES) if (f.flip) config[lib.FuseV1Options[f.name]] = f.enabled;
  return config;
}

/**
 * What is wrong with a wire @electron/fuses' getCurrentFuseWire read (`{version: '1', 0: 48, 1: 49, …}`), in words; [] when every
 * fuse is as MuxCode ships it. A fuse Electron removed counts as disabled. Pure.
 */
function fuseProblems(wire, lib = require('@electron/fuses')) {
  if (!wire || `${wire.version}` !== lib.FuseVersion.V1) return [`the fuse wire is version ${wire?.version ?? 'none'}, expected ${lib.FuseVersion.V1}`];
  const problems = [];
  for (const f of EXPECTED_FUSES) {
    const state = wire[lib.FuseV1Options[f.name]];
    if (state === undefined) problems.push(`${f.name} is not in this Electron's fuse wire`);
    else if (f.enabled && state !== ENABLED) problems.push(`${f.name} is ${stateWord(state)}, expected enabled`);
    else if (!f.enabled && state !== DISABLED && state !== REMOVED) problems.push(`${f.name} is ${stateWord(state)}, expected disabled`);
  }
  return problems;
}

function stateWord(state) {
  return state === ENABLED ? 'enabled' : state === DISABLED ? 'disabled' : state === REMOVED ? 'removed' : `unreadable (${state})`;
}

/** Throws with every fuse that is not as MuxCode ships it. */
function assertFuses(wire, lib) {
  const problems = fuseProblems(wire, lib);
  if (problems.length) throw new Error(`Electron fuses: ${problems.join('; ')}`);
}

/** The build log's line: every fuse in the wire by name. */
function describeFuses(wire, lib = require('@electron/fuses')) {
  const out = [];
  for (let i = 0; wire && wire[i] !== undefined; i++) out.push(`${lib.FuseV1Options[i] ?? `fuse ${i}`} ${stateWord(wire[i])}`);
  return out.join(', ');
}

/** Flips the fuses in the Electron of `app` (a .app bundle) and reads them back; throws when they did not take. Before any signing. */
async function closeFuses(app, lib = require('@electron/fuses')) {
  await lib.flipFuses(app, fuseConfig(lib));
  const wire = await lib.getCurrentFuseWire(app);
  assertFuses(wire, lib);
  return wire;
}

/** The fuses of the Electron in `app`, read back, asserted: the check after the last signature. */
async function checkFuses(app, lib = require('@electron/fuses')) {
  const wire = await lib.getCurrentFuseWire(app);
  assertFuses(wire, lib);
  return wire;
}

/**
 * The header of an asar archive, the bytes Electron hashes for ElectronAsarIntegrity: two Chromium pickles — 8 bytes whose second u32
 * is the header pickle's size, then that pickle (u32 payload size, u32 string length, the JSON string).
 */
function asarHeader(file) {
  const fd = openSync(file, 'r');
  try {
    const size = Buffer.alloc(8);
    if (readSync(fd, size, 0, 8, 0) !== 8) throw new Error(`${path.basename(file)} is too short to be an asar archive`);
    const pickleSize = size.readUInt32LE(4);
    const pickle = Buffer.alloc(pickleSize);
    if (pickleSize < 8 || readSync(fd, pickle, 0, pickleSize, 8) !== pickleSize) throw new Error(`${path.basename(file)} has a cut-off header`);
    const length = pickle.readUInt32LE(4);
    if (8 + length > pickleSize) throw new Error(`${path.basename(file)} has a cut-off header`);
    return pickle.subarray(8, 8 + length);
  } finally {
    closeSync(fd);
  }
}

/** SHA-256 of an asar archive's header, hex: what Electron compares with Info.plist's ElectronAsarIntegrity at launch. */
function asarHeaderHash(file) {
  return createHash('sha256').update(asarHeader(file)).digest('hex');
}

/**
 * What is wrong between Info.plist's ElectronAsarIntegrity (`integrity`, as plutil prints it as JSON; undefined when absent) and the
 * archives' header hashes (`hashes`, keyed like the plist: `Resources/app.asar`). Pure.
 */
function asarIntegrityProblems({ integrity, hashes }) {
  if (!integrity || typeof integrity !== 'object') {
    return ['Info.plist has no ElectronAsarIntegrity, and with EnableEmbeddedAsarIntegrityValidation on MuxCode would not start'];
  }
  const problems = [];
  if (!('Resources/app.asar' in hashes)) problems.push('there is no Resources/app.asar, and with OnlyLoadAppFromAsar on MuxCode would not start');
  for (const [name, hash] of Object.entries(hashes)) {
    const entry = integrity[name];
    if (!entry) problems.push(`Info.plist's ElectronAsarIntegrity has no entry for ${name}`);
    else if (`${entry.algorithm}`.toUpperCase() !== 'SHA256') problems.push(`${name}'s integrity is ${entry.algorithm}, expected SHA256`);
    else if (`${entry.hash}`.toLowerCase() !== hash) problems.push(`${name}'s header does not match the hash in Info.plist`);
  }
  return problems;
}

/** Every .asar in the app's Resources hashed, against Info.plist's ElectronAsarIntegrity; throws with every problem. */
function assertAsarIntegrity(app) {
  const resources = path.join(app, 'Contents', 'Resources');
  const hashes = {};
  for (const name of existsSync(resources) ? readdirSync(resources) : []) {
    if (name.endsWith('.asar')) hashes[`Resources/${name}`] = asarHeaderHash(path.join(resources, name));
  }
  const out = spawnSync('plutil', ['-extract', 'ElectronAsarIntegrity', 'json', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' });
  let integrity;
  if (out.status === 0) {
    try {
      integrity = JSON.parse(out.stdout);
    } catch {
      integrity = undefined;
    }
  }
  const problems = asarIntegrityProblems({ integrity, hashes });
  if (problems.length) throw new Error(`App archive integrity: ${problems.join('; ')}`);
  return hashes;
}

module.exports = {
  EXPECTED_FUSES, fuseConfig, fuseProblems, assertFuses, describeFuses, closeFuses, checkFuses,
  asarHeader, asarHeaderHash, asarIntegrityProblems, assertAsarIntegrity,
};
