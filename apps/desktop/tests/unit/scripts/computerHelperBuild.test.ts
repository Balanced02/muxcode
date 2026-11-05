// The computer helper's build and signing checks (docs/ARCHITECTURE.md §5.21, BUILD-NOTES §12). The real signing runs in
// `npm run dist`; here, the assertions sign.cjs makes (the hardened runtime a --deep pass would strip without failing verification,
// TF 5.17; a designated requirement that keeps a grant across updates; the payload's manifest and its round trip), that the helper app
// is packaged as a payload and never copied into Contents/Helpers (TCC names the outer app of a nested one, TF 5.17), the policy the
// build seals into the helper, the dev helper's extra keys (its one peer, and the capture test's opt-in), and the MUXCODE_SKIP_HELPER
// switch.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computerPolicyDocument } from '@shared/computer';
import { PAYLOAD_DIR, PAYLOAD_MANIFEST, PAYLOAD_ZIP } from '../../../src/main/computer/helperInstall';

const require = createRequire(import.meta.url);
const desktop = path.resolve(__dirname, '../../..');
const sign = require(path.join(desktop, 'build/sign.cjs')) as {
  assertHelperSignature: (o: Record<string, unknown>) => void;
  grantsNothing: (xml: string) => boolean;
  assertStableRequirement: (dr: string, adHoc: boolean) => void;
  payloadManifest: (o: { described: Record<string, unknown>; version: string; bytes: number }) => Record<string, unknown>;
  assertPayloadRoundTrip: (o: { manifest: Record<string, unknown>; unpacked: Record<string, unknown>; verified: boolean }) => void;
  PAYLOAD: { dir: string; zip: string; manifest: string };
};

const TEAM = 'ABCDE12345';
const RUNTIME = 0x10000;
const signed = {
  app: { identifier: 'app.muxcode', teamIdentifier: TEAM, flags: 0 },
  helper: { identifier: 'app.muxcode.computer', teamIdentifier: TEAM, flags: RUNTIME },
  peercheck: { identifier: 'app.muxcode.computer.peercheck', teamIdentifier: TEAM, flags: RUNTIME },
  helperEntitlements: '<?xml version="1.0"?><plist version="1.0"><dict></dict></plist>',
  adHoc: false,
};

describe('sign.cjs: the checks after signing', () => {
  it('passes a helper and peercheck signed inside-out', () => {
    expect(() => sign.assertHelperSignature(signed)).not.toThrow();
    expect(() => sign.assertHelperSignature({ ...signed, helperEntitlements: '' })).not.toThrow();
  });

  it('fails a helper that lost the hardened runtime (what a late --deep pass does, and verify does not catch)', () => {
    expect(() => sign.assertHelperSignature({ ...signed, helper: { ...signed.helper, flags: 0 } })).toThrow(/helper lost the hardened runtime/);
    expect(() => sign.assertHelperSignature({ ...signed, peercheck: { ...signed.peercheck, flags: 0x2 } })).toThrow(/peercheck lost/);
  });

  it('fails the wrong identifiers', () => {
    expect(() => sign.assertHelperSignature({ ...signed, helper: { ...signed.helper, identifier: 'MuxCodeComputerHelper' } })).toThrow(/expected "app.muxcode.computer"/);
    expect(() => sign.assertHelperSignature({ ...signed, peercheck: { ...signed.peercheck, identifier: 'muxcode-peercheck' } })).toThrow(/peercheck is signed as/);
  });

  it('fails a helper signed by another team, or an app with none (and never prints a team)', () => {
    let message = '';
    try {
      sign.assertHelperSignature({ ...signed, helper: { ...signed.helper, teamIdentifier: 'ZZZZZ99999' } });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/team is not the app's/);
    expect(message).not.toContain(TEAM);
    expect(message).not.toContain('ZZZZZ99999');
    expect(() => sign.assertHelperSignature({ ...signed, app: { ...signed.app, teamIdentifier: 'not set' } })).toThrow(/no team/);
  });

  it('skips the team comparison for an ad-hoc build, which has none (the build log warns instead)', () => {
    const none = { teamIdentifier: 'not set' };
    expect(() => sign.assertHelperSignature({
      ...signed, adHoc: true, app: { ...signed.app, ...none }, helper: { ...signed.helper, ...none }, peercheck: { ...signed.peercheck, ...none },
    })).not.toThrow();
  });

  it('fails a helper that carries any entitlement', () => {
    const debuggable = '<plist version="1.0"><dict><key>com.apple.security.get-task-allow</key><true/></dict></plist>';
    expect(sign.grantsNothing(debuggable)).toBe(false);
    expect(() => sign.assertHelperSignature({ ...signed, helperEntitlements: debuggable })).toThrow(/carries entitlements/);
    expect(sign.grantsNothing('<plist version="1.0">\n<dict/>\n</plist>')).toBe(true);
  });
});

describe('identity.cjs teamRequirement: grants keyed to the team, not to an Apple Development certificate\'s name', () => {
  const { teamRequirement } = require(path.join(desktop, 'build/identity.cjs')) as { teamRequirement: (dr: string, team?: string) => string | undefined };
  const dev = 'Executable=/x\ndesignated => identifier "app.muxcode.computer" and anchor apple generic and certificate leaf[subject.CN] = "Apple Development: Alex Doe (QWERT12345)" and certificate 1[field.1.2.840.113635.100.6.2.1] /* exists */\n';

  it('replaces the certificate\'s name with the team, and the result passes assertStableRequirement', () => {
    const r = teamRequirement(dev, TEAM)!;
    expect(r).toBe(`designated => identifier "app.muxcode.computer" and anchor apple generic and certificate leaf[subject.OU] = "${TEAM}" and certificate 1[field.1.2.840.113635.100.6.2.1] /* exists */`);
    expect(r).not.toContain('Alex Doe');
    expect(() => sign.assertStableRequirement(r, false)).not.toThrow();
    expect(() => sign.assertStableRequirement(dev, false)).toThrow(/doesn't name the team/);
  });

  it('leaves a requirement that already names the team, an ad-hoc one, and a bad team alone', () => {
    expect(teamRequirement(`designated => identifier "app.muxcode.computer" and anchor apple generic and certificate leaf[subject.OU] = "${TEAM}"`, TEAM)).toBeUndefined();
    expect(teamRequirement('designated => cdhash H"0123456789abcdef0123456789abcdef01234567"', 'not set')).toBeUndefined();
    expect(teamRequirement(dev, 'not set')).toBeUndefined();
    expect(teamRequirement(dev, 'abc" or true')).toBeUndefined();
  });
});

describe('sign.cjs: the helper is a payload, never an app nested in MuxCode', () => {
  it('writes the payload where main reads it', () => {
    expect(sign.PAYLOAD).toEqual({ dir: PAYLOAD_DIR, zip: PAYLOAD_ZIP, manifest: PAYLOAD_MANIFEST });
    expect(sign.PAYLOAD.zip.endsWith('.app')).toBe(false);   // LaunchServices never registers a zip as an app
  });

  it('electron-builder copies only peercheck into Contents/Helpers: the helper app is packaged by sign.cjs', () => {
    const yml = readFileSync(path.join(desktop, 'electron-builder.yml'), 'utf8');
    const extraFiles = /^extraFiles:\n((?:[ ]{2}.*\n)+)/m.exec(yml)?.[1] ?? '';
    expect(extraFiles).toContain('muxcode-peercheck');
    expect(extraFiles).not.toMatch(/Computer Helper\.app/);
  });

  it('a designated requirement of identifier + team, so a Screen Recording grant survives every update', () => {
    const developerId = 'designated => identifier "app.muxcode.computer" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = ABCDE12345';
    expect(() => sign.assertStableRequirement(developerId, false)).not.toThrow();
    expect(() => sign.assertStableRequirement('designated => cdhash H"0123456789abcdef0123456789abcdef01234567"', false)).toThrow(/doesn't name its identifier/);
    expect(() => sign.assertStableRequirement('designated => identifier "app.muxcode.computer" and anchor apple generic', false)).toThrow(/doesn't name the team/);
    let message = '';
    try {
      sign.assertStableRequirement('designated => identifier "app.muxcode.computer.other" and certificate leaf[subject.OU] = ABCDE12345', false);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toContain('ABCDE12345');
    // Ad hoc: no team to name (the build warns, and computer control can't work in such a build).
    expect(() => sign.assertStableRequirement('designated => identifier "app.muxcode.computer" and cdhash H"00"', true)).not.toThrow();
  });

  it('an ad-hoc build (no certificate on this Mac) still builds: the real ad-hoc requirement is a cdhash alone', () => {
    // A copy of /usr/bin/true in a bundle, signed ad hoc exactly as sign.cjs signs the helper (no identity, no keychain, no prompt).
    const root = mkdtempSync(path.join(os.tmpdir(), 'mcc-adhoc-dr-'));
    try {
      const bundle = path.join(root, 'MuxCode Computer Helper.app');
      mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
      writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'
        + '<key>CFBundleIdentifier</key><string>app.muxcode.computer</string><key>CFBundleExecutable</key><string>MuxCodeComputerHelper</string>'
        + '<key>CFBundlePackageType</key><string>APPL</string></dict></plist>\n');
      copyFileSync('/usr/bin/true', path.join(bundle, 'Contents', 'MacOS', 'MuxCodeComputerHelper'));
      execFileSync('/usr/bin/codesign', ['--force', '--timestamp=none', '--options', 'runtime', '--sign', '-', bundle], { stdio: 'ignore', env: { PATH: '/usr/bin:/bin' } });
      const r = spawnSync('/usr/bin/codesign', ['-d', '-r-', bundle], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
      const dr = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      expect(dr).toMatch(/designated => cdhash H"[0-9a-f]{40}"/);
      expect(() => sign.assertStableRequirement(dr, true)).not.toThrow();
      // The same requirement from a certificate identity would lose every grant on the next build: that fails.
      expect(() => sign.assertStableRequirement(dr, false)).toThrow(/doesn't name its identifier/);
      expect(() => sign.assertStableRequirement('designated => identifier "app.muxcode.other"', true)).toThrow(/neither its identifier nor an ad-hoc cdhash/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('the manifest records the signed build: identifier, version, cdhash and size', () => {
    const cdhash = 'AB'.repeat(20);
    expect(sign.payloadManifest({ described: { identifier: 'app.muxcode.computer', cdhash }, version: '0.1.0', bytes: 4_213_000 }))
      .toEqual({ identifier: 'app.muxcode.computer', version: '0.1.0', cdhash: cdhash.toLowerCase(), bytes: 4_213_000 });
    expect(() => sign.payloadManifest({ described: { identifier: 'app.muxcode.computer' }, version: '0.1.0', bytes: 1 })).toThrow(/no cdhash/);
  });

  it('the payload unpacked again must be exactly the manifest’s signed helper', () => {
    const manifest = { identifier: 'app.muxcode.computer', version: '0.1.0', cdhash: 'ab'.repeat(20) };
    const unpacked = { identifier: 'app.muxcode.computer', flags: RUNTIME, cdhash: 'ab'.repeat(20) };
    expect(() => sign.assertPayloadRoundTrip({ manifest, unpacked, verified: true })).not.toThrow();
    expect(() => sign.assertPayloadRoundTrip({ manifest, unpacked, verified: false })).toThrow(/does not verify/);
    expect(() => sign.assertPayloadRoundTrip({ manifest, unpacked: { ...unpacked, flags: 0 }, verified: true })).toThrow(/no hardened runtime/);
    expect(() => sign.assertPayloadRoundTrip({ manifest, unpacked: { ...unpacked, cdhash: 'cd'.repeat(20) }, verified: true })).toThrow(/not the manifest's build/);
    expect(() => sign.assertPayloadRoundTrip({ manifest, unpacked: { ...unpacked, identifier: 'x' }, verified: true })).toThrow(/signed as "x"/);
  });
});

describe('the policy sealed into the helper', () => {
  it('is exactly @shared/computer’s never list and combos', () => {
    const out = execFileSync(process.execPath, ['--import', './tools/ts-aliases.mjs', 'scripts/gen-computer-policy.ts'], { cwd: desktop, encoding: 'utf8' });
    expect(JSON.parse(out)).toEqual(computerPolicyDocument());
  });
});

const devKeys = require(path.join(desktop, 'build/helper-dev-keys.cjs')) as {
  CAPTURE_TEST_WINDOW_MS: number;
  devPlistKeys: (o: { cdhash: string; captureTest: boolean; now: number }) => string;
  helperBuildArgs: (argv: string[]) => { dev: boolean; captureTest: boolean } | { error: string };
};

describe('the dev helper’s sealed keys: its one peer, and the capture test only when asked for (security review CC-SEC-2)', () => {
  const cdhash = 'ab'.repeat(20);
  const now = 1_790_000_000_000;

  it('the everyday dev helper carries no capture test: captureDisplayForTest does not exist in it', () => {
    const keys = devKeys.devPlistKeys({ cdhash, captureTest: false, now });
    expect(keys).toBe(`  <key>MuxDevPeerCDHash</key><string>${cdhash}</string>\n`);
    expect(keys).not.toContain('MuxCaptureTestUntil');
    expect(devKeys.helperBuildArgs(['--dev'])).toEqual({ dev: true, captureTest: false });
  });

  it('--capture-test seals a deadline an hour out, as an integer the helper reads as a number', () => {
    expect(devKeys.CAPTURE_TEST_WINDOW_MS).toBe(3_600_000);
    const keys = devKeys.devPlistKeys({ cdhash, captureTest: true, now });
    expect(keys).toContain(`<key>MuxCaptureTestUntil</key><integer>${now + 3_600_000}</integer>`);
    expect(devKeys.helperBuildArgs(['--dev', '--capture-test'])).toEqual({ dev: true, captureTest: true });
    expect(() => devKeys.devPlistKeys({ cdhash: 'nope', captureTest: false, now })).toThrow(/not a cdhash/);
  });

  it('--capture-test without --dev is refused before anything is built (a release helper never has the method)', () => {
    expect(devKeys.helperBuildArgs(['--capture-test'])).toMatchObject({ error: expect.stringMatching(/dev helper only/) });
    const r = spawnSync(process.execPath, ['scripts/build-computer-helper.mjs', '--capture-test'], {
      cwd: desktop, encoding: 'utf8', env: { ...process.env, MUXCODE_SKIP_HELPER: '1' },   // refused before the skip is even read
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--capture-test is for the dev helper only/);
    expect(r.stdout).not.toMatch(/Compiling|Building/);
  });
});

describe('MUXCODE_SKIP_HELPER', () => {
  it('builds nothing and says so', () => {
    const r = spawnSync(process.execPath, ['scripts/build-computer-helper.mjs'], {
      cwd: desktop, encoding: 'utf8', env: { ...process.env, MUXCODE_SKIP_HELPER: '1' },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/skipped \(MUXCODE_SKIP_HELPER=1\)/);
  });
});
