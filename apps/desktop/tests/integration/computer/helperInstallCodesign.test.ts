// The installer's REAL system calls (installerDeps.ts codesignInstallerDeps, docs/ARCHITECTURE.md §5.21) against throwaway bundles in a
// temp dir: a copy of /usr/bin/true signed AD HOC (`codesign --sign -`: no identity, no keychain, no prompt). An ad-hoc signature has no
// team, so every "is this MuxCode's helper?" answer here is no — the negative checks a real signature can exercise; the positive path is
// the test double's (helperInstall.test.ts) and the owner's manual checklist. tccutil is never run: only its refusal of other ids is.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HelperInstaller, InstallError, installMessages } from '../../../src/main/computer/helperInstall';
import { codesignInstallerDeps, parseCodesignDescription, teamRequirement } from '../../../src/main/computer/installerDeps';

const HELPER_APP = 'MuxCode Computer Helper.app';
let root: string;
const env = () => ({ PATH: '/usr/bin:/bin', HOME: root });
const deps = () => codesignInstallerDeps({ env, appBundle: path.join(root, 'nothing.app'), trash: async () => { throw new Error('no trash in this test'); } });

/** A bundle around a copy of /usr/bin/true, signed ad hoc. */
function adHocBundle(at: string, o: { identifier?: string; runtime?: boolean; version?: string } = {}): string {
  const bundle = path.join(at, HELPER_APP);
  mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${o.identifier ?? 'app.muxcode.computer'}</string>
<key>CFBundleExecutable</key><string>MuxCodeComputerHelper</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${o.version ?? '0.1.0'}</string>
</dict></plist>
`);
  copyFileSync('/usr/bin/true', path.join(bundle, 'Contents', 'MacOS', 'MuxCodeComputerHelper'));
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', ...(o.runtime === false ? [] : ['--options', 'runtime']),
    '--identifier', o.identifier ?? 'app.muxcode.computer', bundle], { stdio: 'ignore', env: env() });
  return bundle;
}

const describeText = (bundle: string) => {
  const r = spawnSync('/usr/bin/codesign', ['-dvvv', bundle], { encoding: 'utf8', env: env() });
  return `${r.stdout}${r.stderr}`;
};

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'mcc-codesign-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('reading a real signature', () => {
  it('codesign -dvvv: identifier, cdhash, the hardened runtime, and no team for an ad-hoc signature', () => {
    const withRuntime = adHocBundle(path.join(root, 'a'));
    const facts = parseCodesignDescription(describeText(withRuntime));
    expect(facts.identifier).toBe('app.muxcode.computer');
    expect(facts.cdhash).toMatch(/^[0-9a-f]{40}$/);
    expect(facts.runtime).toBe(true);
    expect(facts.teamIdentifier).toBeUndefined();
    const without = adHocBundle(path.join(root, 'b'), { runtime: false });
    expect(parseCodesignDescription(describeText(without)).runtime).toBe(false);
  });

  it('describe adds the version from Info.plist; an unsigned folder describes as nothing', async () => {
    const bundle = adHocBundle(path.join(root, 'c'), { version: '0.0.9' });
    expect(await deps().describe(bundle)).toMatchObject({ identifier: 'app.muxcode.computer', version: '0.0.9', runtime: true });
    const bare = path.join(root, 'bare', HELPER_APP, 'Contents');
    mkdirSync(bare, { recursive: true });
    expect(await deps().describe(path.dirname(bare))).toBeUndefined();
  });

  it('an ad-hoc helper never satisfies "signed by MuxCode’s team", whatever identifier it carries', async () => {
    const bundle = adHocBundle(path.join(root, 'd'));
    expect(await deps().signedBy(bundle, 'app.muxcode.computer', 'ABCDE12345')).toBe(false);
    // Malformed ids or teams never reach a requirement string.
    expect(teamRequirement('app.muxcode.computer', 'abc')).toBeUndefined();
    expect(teamRequirement('app" or anchor apple', 'ABCDE12345')).toBeUndefined();
    expect(await deps().signedBy(bundle, 'app.muxcode.computer', 'ABC" or 1')).toBe(false);
    expect(teamRequirement('app.muxcode.computer', 'ABCDE12345'))
      .toBe('anchor apple generic and identifier "app.muxcode.computer" and certificate leaf[subject.OU] = "ABCDE12345"');
  });

  it('an ad-hoc MuxCode has no team to hold a helper against', async () => {
    const app = adHocBundle(path.join(root, 'e'), { identifier: 'app.muxcode' });
    const d = codesignInstallerDeps({ env, appBundle: app, trash: async () => undefined });
    expect(await d.ownTeam()).toBeUndefined();
  });

  it('the zip keeps the helper’s signature byte for byte (ditto, as sign.cjs packs it)', async () => {
    const bundle = adHocBundle(path.join(root, 'f'));
    const zip = path.join(root, 'f.zip');
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noqtn', '--keepParent', bundle, zip], { env: env() });
    const out = path.join(root, 'f-out');
    mkdirSync(out);
    await deps().extract(zip, out);
    expect(readdirSync(out)).toEqual([HELPER_APP]);
    expect(spawnSync('/usr/bin/codesign', ['--verify', '--strict', path.join(out, HELPER_APP)]).status).toBe(0);
    expect(parseCodesignDescription(describeText(path.join(out, HELPER_APP))).cdhash).toBe(parseCodesignDescription(describeText(bundle)).cdhash);
  });

  it('never runs tccutil for anything but the helper’s own id', async () => {
    for (const id of ['app.muxcode', 'app.muxcode.computer.dev', 'com.example.app']) {
      await expect(deps().resetScreenRecording(id)).rejects.toThrow(/only ever run for the computer helper/);
    }
  });
});

describe('the installer on real signatures', () => {
  it('refuses a payload that isn’t signed by MuxCode’s team, and leaves nothing behind', async () => {
    const base = path.join(root, 'install-1');
    const payloadDir = path.join(base, 'payload');
    mkdirSync(payloadDir, { recursive: true });
    const bundle = adHocBundle(path.join(base, 'stage'));
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noqtn', '--keepParent', bundle, path.join(payloadDir, `${HELPER_APP}.zip`)]);
    const cdhash = parseCodesignDescription(describeText(bundle)).cdhash!;
    writeFileSync(path.join(payloadDir, 'manifest.json'), JSON.stringify({ identifier: 'app.muxcode.computer', version: '0.1.0', cdhash }));
    const home = path.join(base, 'home');
    mkdirSync(home);
    const installer = new HelperInstaller({
      plan: { payloadDir, installDir: path.join(home, 'Applications'), signing: 'codesign' }, bundleId: 'app.muxcode.computer', appName: HELPER_APP,
      appVersion: '0.1.0', deps: { ...deps(), ownTeam: async () => 'ABCDE12345' }, home,
    });
    await expect(installer.install()).rejects.toThrow(InstallError);
    await expect(installer.install()).rejects.toThrow(installMessages.payload("it isn't signed by MuxCode's developer"));
    expect(readdirSync(path.join(home, 'Applications'))).toEqual([]);
  });

  it('an ad-hoc app already at the destination is not ours: refused, untouched', async () => {
    const base = path.join(root, 'install-2');
    const home = path.join(base, 'home');
    const apps = path.join(home, 'Applications');
    mkdirSync(apps, { recursive: true });
    adHocBundle(apps);
    const payloadDir = path.join(base, 'payload');
    mkdirSync(payloadDir);
    writeFileSync(path.join(payloadDir, 'manifest.json'), JSON.stringify({ identifier: 'app.muxcode.computer', version: '0.1.0', cdhash: 'ab'.repeat(20) }));
    const installer = new HelperInstaller({
      plan: { payloadDir, installDir: apps, signing: 'codesign' }, bundleId: 'app.muxcode.computer', appName: HELPER_APP,
      appVersion: '0.1.0', deps: { ...deps(), ownTeam: async () => 'ABCDE12345' }, home,
    });
    expect(await installer.check()).toEqual({ state: 'foreign', message: installMessages.foreign('~/Applications/MuxCode Computer Helper.app') });
    await expect(installer.verifyForLaunch()).rejects.toThrow(installMessages.foreign('~/Applications/MuxCode Computer Helper.app'));
    await expect(installer.install()).rejects.toThrow(installMessages.foreign('~/Applications/MuxCode Computer Helper.app'));
    expect(existsSync(path.join(apps, HELPER_APP, 'Contents', 'MacOS', 'MuxCodeComputerHelper'))).toBe(true);
  });
});
