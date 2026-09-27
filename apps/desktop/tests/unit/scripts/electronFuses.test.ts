// MuxCode's Electron fuses at package time (build/fuses.cjs, run by build/sign.cjs; ARCHITECTURE §5.21, TF 5.17, BUILD-NOTES §12):
// what the build flips and what it only checks, the check that fails the build when a fuse is not as MuxCode ships it (read back with
// @electron/fuses), the flip on a stand-in framework, the order in sign.cjs (flipped before the first signature, read back after the
// last), and the app.asar integrity the integrity fuse enforces at launch — hashed the way electron-builder writes it into Info.plist.
// Nothing here signs, launches or registers anything: the stand-in "apps" are folders in the temp dir.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FUSE_INDEX, FUSE_SENTINEL } from '../../../src/main/computer/fuses';

const require = createRequire(import.meta.url);
const desktop = path.resolve(__dirname, '../../..');
const fuses = require(path.join(desktop, 'build/fuses.cjs')) as {
  EXPECTED_FUSES: readonly { name: string; enabled: boolean; flip: boolean }[];
  fuseConfig: () => Record<string, unknown>;
  fuseProblems: (wire: unknown) => string[];
  assertFuses: (wire: unknown) => void;
  describeFuses: (wire: unknown) => string;
  closeFuses: (app: string) => Promise<Record<string, unknown>>;
  checkFuses: (app: string) => Promise<Record<string, unknown>>;
  asarHeaderHash: (file: string) => string;
  asarIntegrityProblems: (o: { integrity: unknown; hashes: Record<string, string> }) => string[];
  assertAsarIntegrity: (app: string) => Record<string, string>;
};
const electronFuses = require('@electron/fuses') as {
  FuseV1Options: Record<string, number | string>;
  getCurrentFuseWire: (p: string) => Promise<Record<string, unknown>>;
};
// electron-builder's own asar code: what writes ElectronAsarIntegrity into Info.plist, and the asar packer it uses.
const builderRequire = createRequire(require.resolve('app-builder-lib/package.json', { paths: [path.dirname(require.resolve('electron-builder/package.json'))] }));
const integrity = builderRequire('./out/asar/integrity.js') as {
  computeData: (o: { resourcesPath: string; resourcesRelativePath: string; resourcesDestinationPath: string; extraResourceMatchers: [] }) =>
    Promise<Record<string, { algorithm: string; hash: string }>>;
};
const asar = builderRequire('@electron/asar') as {
  createPackageWithOptions: (src: string, dest: string, o: { unpack?: string }) => Promise<unknown>;
};

/** An enabled fuse's byte in the wire ('1'). */
const ON = 0x31;
/** A wire as @electron/fuses' getCurrentFuseWire returns it, from a '0'/'1'/'r' string. */
const wireOf = (states: string, version = '1'): Record<string, unknown> =>
  Object.fromEntries([['version', version], ...[...states].map((c, i) => [String(i), c.charCodeAt(0)])]);
/** Electron 44.4.1 as it ships (read from node_modules/electron, TF 5.17 F1), and MuxCode's packaged wire. */
const STOCK_44 = '101100011';
const SHIPPED = '010011011';

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
const tempDir = (prefix: string) => {
  const d = mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
};

/** A folder shaped like an Electron .app whose framework is filler around a fuse wire (nothing in it runs). */
function standInApp(states: string, version = 1): { app: string; framework: string } {
  const app = path.join(tempDir('mcc-fuses-'), 'Stand In.app');
  const dir = path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework');
  mkdirSync(dir, { recursive: true });
  const framework = path.join(dir, 'Electron Framework');
  writeFileSync(framework, Buffer.concat([
    Buffer.alloc(4096, 7), Buffer.from(FUSE_SENTINEL, 'latin1'), Buffer.from([version, states.length]), Buffer.from(states, 'latin1'), Buffer.alloc(4096, 9),
  ]));
  return { app, framework };
}

describe('build/fuses.cjs: what MuxCode ships with', () => {
  it('flips RunAsNode, NODE_OPTIONS and --inspect off and asar integrity, asar-only and cookie encryption on — and nothing else', () => {
    const byName = Object.fromEntries(fuses.EXPECTED_FUSES.map((f) => [f.name, f]));
    expect(Object.keys(byName)).toEqual(Object.keys(FUSE_INDEX));
    for (const [name, index] of Object.entries(FUSE_INDEX)) expect(electronFuses.FuseV1Options[name]).toBe(index);   // main's reader agrees
    expect(fuses.fuseConfig()).toEqual({ version: '1', 0: false, 1: true, 2: false, 3: false, 4: true, 5: true });
    // Left as Electron ships them (the renderer is file://, so GrantFileProtocolExtraPrivileges stays on), and only checked.
    expect(byName.LoadBrowserProcessSpecificV8Snapshot).toEqual({ name: 'LoadBrowserProcessSpecificV8Snapshot', enabled: false, flip: false });
    expect(byName.GrantFileProtocolExtraPrivileges).toEqual({ name: 'GrantFileProtocolExtraPrivileges', enabled: true, flip: false });
  });

  it('passes the packaged wire, and one where Electron removed a fuse MuxCode turns off', () => {
    expect(fuses.fuseProblems(wireOf(SHIPPED))).toEqual([]);
    expect(fuses.fuseProblems(wireOf(`r${SHIPPED.slice(1)}`))).toEqual([]);
    expect(() => fuses.assertFuses(wireOf(SHIPPED))).not.toThrow();
    expect(fuses.describeFuses(wireOf(SHIPPED))).toBe('RunAsNode disabled, EnableCookieEncryption enabled, EnableNodeOptionsEnvironmentVariable disabled, '
      + 'EnableNodeCliInspectArguments disabled, EnableEmbeddedAsarIntegrityValidation enabled, OnlyLoadAppFromAsar enabled, '
      + 'LoadBrowserProcessSpecificV8Snapshot disabled, GrantFileProtocolExtraPrivileges enabled, fuse 8 enabled');
  });

  it('fails the build on stock Electron, naming every fuse that is wrong', () => {
    expect(fuses.fuseProblems(wireOf(STOCK_44))).toEqual([
      'RunAsNode is enabled, expected disabled',
      'EnableCookieEncryption is disabled, expected enabled',
      'EnableNodeOptionsEnvironmentVariable is enabled, expected disabled',
      'EnableNodeCliInspectArguments is enabled, expected disabled',
      'EnableEmbeddedAsarIntegrityValidation is disabled, expected enabled',
      'OnlyLoadAppFromAsar is disabled, expected enabled',
    ]);
    expect(() => fuses.assertFuses(wireOf(STOCK_44))).toThrow(/^Electron fuses: RunAsNode is enabled, expected disabled; /);
  });

  it('fails one fuse at a time, a drift in the ones it leaves alone, another wire version, and an Electron too old to have them', () => {
    const flip = (i: number, c: string) => `${SHIPPED.slice(0, i)}${c}${SHIPPED.slice(i + 1)}`;
    expect(fuses.fuseProblems(wireOf(flip(3, '1')))).toEqual(['EnableNodeCliInspectArguments is enabled, expected disabled']);
    expect(fuses.fuseProblems(wireOf(flip(4, 'r')))).toEqual(['EnableEmbeddedAsarIntegrityValidation is removed, expected enabled']);
    expect(fuses.fuseProblems(wireOf(flip(7, '0')))).toEqual(['GrantFileProtocolExtraPrivileges is disabled, expected enabled']);
    expect(fuses.fuseProblems(wireOf(flip(2, 'x')))).toEqual(['EnableNodeOptionsEnvironmentVariable is unreadable (120), expected disabled']);
    expect(fuses.fuseProblems(wireOf(SHIPPED, '2'))).toEqual(['the fuse wire is version 2, expected 1']);
    expect(fuses.fuseProblems(undefined)).toEqual(['the fuse wire is version none, expected 1']);
    expect(fuses.fuseProblems(wireOf('0100'))).toEqual([
      'EnableEmbeddedAsarIntegrityValidation is not in this Electron\'s fuse wire', 'OnlyLoadAppFromAsar is not in this Electron\'s fuse wire',
      'LoadBrowserProcessSpecificV8Snapshot is not in this Electron\'s fuse wire', 'GrantFileProtocolExtraPrivileges is not in this Electron\'s fuse wire',
    ]);
  });
});

describe('build/fuses.cjs: the flip and the read-back, on a stand-in framework', () => {
  it('flips a stock wire into the packaged one, touching no other byte, and reads it back', async () => {
    const { app, framework } = standInApp(STOCK_44);
    const before = readFileSync(framework);
    const wire = await fuses.closeFuses(app);
    expect(wire).toEqual(wireOf(SHIPPED));
    const after = readFileSync(framework);
    const at = before.indexOf(Buffer.from(FUSE_SENTINEL, 'latin1')) + FUSE_SENTINEL.length + 2;
    expect(after.length).toBe(before.length);
    expect(after.subarray(at, at + 9).toString('latin1')).toBe(SHIPPED);
    expect(Buffer.concat([after.subarray(0, at), after.subarray(at + 9)])).toEqual(Buffer.concat([before.subarray(0, at), before.subarray(at + 9)]));
    await expect(fuses.checkFuses(app)).resolves.toEqual(wireOf(SHIPPED));
  });

  it('fails when the flip cannot take: an Electron whose wire is too short, or a wire of another version', async () => {
    await expect(fuses.closeFuses(standInApp('101').app)).rejects.toThrow(/not long enough/);
    await expect(fuses.closeFuses(standInApp(STOCK_44, 2).app)).rejects.toThrow(/fuse wire version/);
  });

  it('the check after signing fails an app whose fuses were never flipped (or were flipped back)', async () => {
    await expect(fuses.checkFuses(standInApp(STOCK_44).app)).rejects.toThrow(/^Electron fuses: RunAsNode is enabled/);
  });

  it('the dev and E2E Electron in node_modules is never flipped: Playwright and helper:probe need it stock', async () => {
    const dev = path.dirname(require.resolve('electron/package.json'));
    const wire = await electronFuses.getCurrentFuseWire(path.join(dev, 'dist', 'Electron.app'));
    expect([wire[0], wire[2], wire[3]]).toEqual([ON, ON, ON]);
    expect(fuses.fuseProblems(wire)).not.toEqual([]);
  });
});

describe('sign.cjs runs the fuses before the first signature and checks them after the last', () => {
  const sign = readFileSync(path.join(desktop, 'build/sign.cjs'), 'utf8');
  const code = sign.slice(sign.indexOf('exports.default'));

  it('flips (and checks app.asar) before `codesign --deep`, and reads them back — and checks app.asar again — after `codesign --verify`', () => {
    const flip = code.indexOf('await closeFuses(app)');
    const asarCheck = code.indexOf('assertAsarIntegrity(app)');
    const firstSign = code.indexOf("codesign('--force', '--deep'");
    const verify = code.indexOf("codesign('--verify', '--deep', '--strict', app)");
    const readBack = code.indexOf('await checkFuses(app)');
    // Steps 1-5 write into Contents (signatures, peercheck, the payload): the archive must still match Info.plist after the last of them.
    const asarRecheck = code.indexOf('assertAsarIntegrity(app)', readBack);
    expect(flip).toBeGreaterThan(0);
    expect(asarCheck).toBeGreaterThan(flip);
    expect(firstSign).toBeGreaterThan(asarCheck);
    expect(verify).toBeGreaterThan(firstSign);
    expect(readBack).toBeGreaterThan(verify);
    expect(asarRecheck).toBeGreaterThan(readBack);
    expect(code.lastIndexOf("codesign('--force'")).toBeLessThan(verify);
  });

  it('electron-builder does not flip them itself: its `electronFuses` step runs after afterPack, so it would break the signature', () => {
    const yml = readFileSync(path.join(desktop, 'electron-builder.yml'), 'utf8');
    expect(yml).toMatch(/^afterPack: build\/sign\.cjs$/m);
    expect(yml).not.toMatch(/^\s*electronFuses:/m);
    // The asar integrity data the integrity fuse needs is electron-builder's to write; turning it off would stop MuxCode at launch.
    expect(yml).not.toMatch(/disableAsarIntegrity/);
    expect(yml).not.toMatch(/^asar:\s*false/m);
  });
});

describe('build/fuses.cjs: app.asar against Info.plist (EnableEmbeddedAsarIntegrityValidation)', () => {
  /** A stand-in app: a real asar (one file unpacked, like node-pty) and the Info.plist electron-builder would write for it. */
  async function packedApp(): Promise<{ app: string; resources: string; hash: string }> {
    const root = tempDir('mcc-asar-');
    const src = path.join(root, 'src');
    mkdirSync(path.join(src, 'native'), { recursive: true });
    writeFileSync(path.join(src, 'package.json'), '{"name":"stand-in","main":"main.js"}');
    writeFileSync(path.join(src, 'main.js'), 'module.exports = 1;\n');
    writeFileSync(path.join(src, 'native', 'addon.node'), 'not really a binary');
    const app = path.join(root, 'Stand In.app');
    const resources = path.join(app, 'Contents', 'Resources');
    mkdirSync(resources, { recursive: true });
    await asar.createPackageWithOptions(src, path.join(resources, 'app.asar'), { unpack: '**/*.node' });
    const computed = await integrity.computeData({ resourcesPath: resources, resourcesRelativePath: 'Resources', resourcesDestinationPath: resources, extraResourceMatchers: [] });
    const plist = path.join(app, 'Contents', 'Info.plist');
    writeFileSync(plist, '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>app.muxcode</string></dict></plist>\n');
    execFileSync('/usr/bin/plutil', ['-insert', 'ElectronAsarIntegrity', '-json', JSON.stringify(computed), plist]);
    return { app, resources, hash: computed['Resources/app.asar']!.hash };
  }

  it('hashes the header exactly as electron-builder does, and passes a matching Info.plist', async () => {
    const { app, resources, hash } = await packedApp();
    expect(fuses.asarHeaderHash(path.join(resources, 'app.asar'))).toBe(hash);
    expect(fuses.assertAsarIntegrity(app)).toEqual({ 'Resources/app.asar': hash });
  });

  it('fails an archive changed after electron-builder hashed it (MuxCode would stop at launch)', async () => {
    const { app, resources } = await packedApp();
    const other = path.join(tempDir('mcc-asar-other-'), 'src');
    mkdirSync(other, { recursive: true });
    writeFileSync(path.join(other, 'package.json'), '{"name":"changed"}');
    await asar.createPackageWithOptions(other, path.join(resources, 'app.asar'), {});
    expect(() => fuses.assertAsarIntegrity(app)).toThrow("App archive integrity: Resources/app.asar's header does not match the hash in Info.plist");
  });

  it('fails an Info.plist without the integrity data, the wrong algorithm, a missing entry, and no app.asar at all', () => {
    const hashes = { 'Resources/app.asar': 'ab'.repeat(32) };
    expect(fuses.asarIntegrityProblems({ integrity: undefined, hashes })).toEqual([
      'Info.plist has no ElectronAsarIntegrity, and with EnableEmbeddedAsarIntegrityValidation on MuxCode would not start',
    ]);
    expect(fuses.asarIntegrityProblems({ integrity: { 'Resources/app.asar': { algorithm: 'SHA1', hash: 'ab'.repeat(32) } }, hashes }))
      .toEqual(["Resources/app.asar's integrity is SHA1, expected SHA256"]);
    expect(fuses.asarIntegrityProblems({ integrity: { 'Resources/other.asar': { algorithm: 'SHA256', hash: 'x' } }, hashes }))
      .toEqual(["Info.plist's ElectronAsarIntegrity has no entry for Resources/app.asar"]);
    expect(fuses.asarIntegrityProblems({ integrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash: 'AB'.repeat(32) } }, hashes })).toEqual([]);
    expect(fuses.asarIntegrityProblems({ integrity: {}, hashes: {} }))
      .toEqual(['there is no Resources/app.asar, and with OnlyLoadAppFromAsar on MuxCode would not start']);
  });
});
