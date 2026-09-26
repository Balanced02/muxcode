// The computer helper's build and signing checks (docs/ARCHITECTURE.md §5.21, BUILD-NOTES §12). The real signing runs in
// `npm run dist`; here, the assertions sign.cjs makes after it (the hardened runtime a later --deep pass would strip without failing
// verification, TF 5.17), the policy the build seals into the helper, and the MUXCODE_SKIP_HELPER switch.
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computerPolicyDocument } from '@shared/computer';

const require = createRequire(import.meta.url);
const desktop = path.resolve(__dirname, '../../..');
const sign = require(path.join(desktop, 'build/sign.cjs')) as {
  assertHelperSignature: (o: Record<string, unknown>) => void;
  grantsNothing: (xml: string) => boolean;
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

describe('the policy sealed into the helper', () => {
  it('is exactly @shared/computer’s never list and combos', () => {
    const out = execFileSync(process.execPath, ['--import', './tools/ts-aliases.mjs', 'scripts/gen-computer-policy.ts'], { cwd: desktop, encoding: 'utf8' });
    expect(JSON.parse(out)).toEqual(computerPolicyDocument());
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
