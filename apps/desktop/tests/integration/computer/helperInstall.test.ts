// Installing the computer helper in ~/Applications (docs/ARCHITECTURE.md §5.21, TF 5.17): the helper must never run from inside
// MuxCode.app, because macOS names the OUTER app in a nested app's prompts (measured 2026-09-27). HelperInstaller over a temp home — never
// the real ~/Applications — with the real ditto extracting a real zip, and the test double of codesign (installerDeps.ts
// fakeInstallerDeps: a bundle's "signature" is its Contents/fake-code.json). Every refusal is checked for what it leaves behind.
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HelperInstaller, INSTALL_TEMP_PREFIX, InstallError, installMessages, NO_TEAM_INSTALL_MESSAGE, readManifest, tildePath, type InstallerDeps,
} from '../../../src/main/computer/helperInstall';
import { fakeInstallerDeps, TCC_RESETTABLE, tccResetArgs } from '../../../src/main/computer/installerDeps';
import { cdhashOf, FAKE_TEAM, HELPER_APP, makeFakePayload, writeFakeBundle } from '../../fixtures/fake-helper-payload.mjs';

let root: string;
let home: string;
let payloadDir: string;
let installDir: string;
let dest: string;
let trashed: string[];
let tcc: string[][];

const WHERE = '~/Applications/MuxCode Computer Helper.app';

function deps(over: Partial<InstallerDeps> = {}): InstallerDeps {
  const base = fakeInstallerDeps({
    team: FAKE_TEAM,
    env: () => ({ PATH: '/usr/bin:/bin', HOME: home }),
    trash: async (p) => {
      trashed.push(p);
      rmSync(p, { recursive: true, force: true });
    },
  });
  return {
    ...base,
    resetPermissions: async (id) => {
      if (!TCC_RESETTABLE.has(id)) throw new Error(`not for ${id}`);
      tcc.push(tccResetArgs(id));   // recorded, never run: a test must not touch the Mac's privacy database
    },
    ...over,
  };
}

function installer(over: Partial<InstallerDeps> = {}, appVersion = '0.1.0', deviceOf?: (p: string) => number): HelperInstaller {
  return new HelperInstaller({
    plan: { payloadDir, installDir, signing: 'fake' }, bundleId: 'app.muxcode.computer', appName: HELPER_APP, appVersion, deps: deps(over), home,
    ...(deviceOf ? { deviceOf } : {}),
  });
}

/** Everything in ~/Applications but the helper: temporary folders must never be left behind. */
const leftovers = () => (existsSync(installDir) ? readdirSync(installDir).filter((n) => n !== HELPER_APP) : []);
const fakeCodeAt = (bundle: string) => JSON.parse(readFileSync(path.join(bundle, 'Contents', 'fake-code.json'), 'utf8')) as Record<string, unknown>;

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(InstallError);
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'mcc-install-'));
  home = path.join(root, 'home');
  mkdirSync(home);
  payloadDir = path.join(root, 'MuxCode.app', 'Contents', 'Resources', 'computer-helper');
  installDir = path.join(home, 'Applications');
  dest = path.join(installDir, HELPER_APP);
  trashed = [];
  tcc = [];
});
afterEach(() => {
  try {
    chmodSync(installDir, 0o755);
  } catch {
    // not made
  }
  rmSync(root, { recursive: true, force: true });
});

describe('the payload', () => {
  it('reads the manifest sign.cjs writes, and refuses a missing or garbled one', () => {
    const { manifest } = makeFakePayload(payloadDir);
    expect(readManifest(payloadDir)).toEqual(manifest);
    writeFileSync(path.join(payloadDir, 'manifest.json'), '{"identifier":"app.muxcode.computer","version":"0.1.0","cdhash":"nope"}');
    expect(() => readManifest(payloadDir)).toThrow(installMessages.payloadMissing);
    rmSync(path.join(payloadDir, 'manifest.json'));
    expect(() => readManifest(payloadDir)).toThrow(installMessages.payloadMissing);
  });

  it('is shown to the owner relative to their home', () => {
    expect(tildePath('/Users/alex/Applications/MuxCode Computer Helper.app', '/Users/alex')).toBe(WHERE);
    // A home that is only a prefix of another folder's name is not that folder's home.
    expect(tildePath('/private/tmp/home-other/Applications/X.app', '/private/tmp/home')).toBe('/private/tmp/home-other/Applications/X.app');
  });
});

describe('install', () => {
  it('creates ~/Applications, extracts the payload, verifies it and moves it into place: an app of its own, not in MuxCode', async () => {
    const { manifest } = makeFakePayload(payloadDir);
    const i = installer();
    expect(i.where).toBe(WHERE);
    expect(await i.check()).toEqual({ state: 'missing' });
    expect(existsSync(installDir)).toBe(false);
    expect(await i.install()).toEqual({ state: 'current', cdhash: manifest.cdhash, version: '0.1.0' });
    expect(lstatSync(installDir).isDirectory()).toBe(true);
    expect(lstatSync(installDir).mode & 0o777).toBe(0o755);
    expect(lstatSync(dest).isDirectory()).toBe(true);
    expect(fakeCodeAt(dest)).toMatchObject({ identifier: 'app.muxcode.computer', team: FAKE_TEAM, cdhash: manifest.cdhash });
    expect(lstatSync(path.join(dest, 'Contents', 'MacOS', 'MuxCodeComputerHelper')).mode & 0o111).not.toBe(0);
    expect(leftovers()).toEqual([]);
    expect(await i.verifyForLaunch()).toEqual({ cdhash: manifest.cdhash });
  });

  it('leaves a current copy alone', async () => {
    makeFakePayload(payloadDir);
    await installer().install();
    const before = lstatSync(dest).ino;
    const extract = vi.fn(async () => undefined);
    expect((await installer({ extract }).install()).state).toBe('current');
    expect(extract).not.toHaveBeenCalled();
    expect(lstatSync(dest).ino).toBe(before);
  });

  it('replaces a stale older version of ours (after a MuxCode update), and the old copy goes', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    writeFakeBundle(dest, { version: '0.0.9', cdhash: cdhashOf('helper 0.0.9') });
    writeFileSync(path.join(dest, 'Contents', 'old-marker'), 'from 0.0.9');
    expect(await installer().check()).toEqual({ state: 'stale', version: '0.0.9' });
    expect((await installer().install()).state).toBe('current');
    expect(fakeCodeAt(dest)).toMatchObject({ version: '0.1.0' });
    expect(existsSync(path.join(dest, 'Contents', 'old-marker'))).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it('a newer copy of ours is a mismatch too: this MuxCode puts its own build back', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    writeFakeBundle(dest, { version: '0.2.0', cdhash: cdhashOf('helper 0.2.0') });
    expect((await installer().check()).state).toBe('stale');
    expect((await installer().install()).state).toBe('current');
    expect(fakeCodeAt(dest)).toMatchObject({ version: '0.1.0' });
  });

  describe('refuses a payload that fails its checks, and leaves no app and no temporary folder', () => {
    const cases: [string, Parameters<typeof makeFakePayload>[1], RegExp][] = [
      ['another team', { code: { team: 'ZZZZZ99999' } }, /isn't signed by MuxCode's developer/],
      ['no team (ad hoc)', { code: { team: null } }, /isn't signed by MuxCode's developer/],
      ['a broken signature', { code: { valid: false } }, /isn't signed by MuxCode's developer/],
      ['another identifier', { code: { identifier: 'app.muxcode.computer.other' } }, /it is signed as app\.muxcode\.computer\.other/],
      ['no hardened runtime', { code: { runtime: false } }, /it has no hardened runtime/],
      ['another version', { code: { version: '0.0.9' }, manifest: { version: '0.1.0' } }, /it is version 0\.0\.9, and MuxCode is 0\.1\.0/],
      ['not the manifest’s build', { manifest: { cdhash: cdhashOf('something else') } }, /not the build this MuxCode was made with/],
    ];
    for (const [what, payload, message] of cases) {
      it(what, async () => {
        makeFakePayload(payloadDir, payload);
        const text = await refusal(installer().install());
        expect(text).toMatch(/^The helper inside this MuxCode didn't pass its checks \(/);
        expect(text).toMatch(message);
        expect(existsSync(dest)).toBe(false);
        expect(leftovers()).toEqual([]);
      });
    }

    it('a payload for another MuxCode version is refused before anything is written', async () => {
      makeFakePayload(payloadDir, { code: { version: '0.2.0' } });
      expect(await refusal(installer({}, '0.1.0').install())).toBe(installMessages.payload('it is version 0.2.0, and MuxCode is 0.1.0'));
      expect(existsSync(installDir)).toBe(false);
    });

    it('an archive holding anything but the helper', async () => {
      makeFakePayload(payloadDir);
      const extract = async (_zip: string, into: string) => {
        writeFakeBundle(path.join(into, HELPER_APP));
        writeFileSync(path.join(into, 'extra'), 'x');
      };
      expect(await refusal(installer({ extract }).install())).toMatch(/holds something other than the helper/);
      expect(existsSync(dest)).toBe(false);
      expect(leftovers()).toEqual([]);
    });

    it('an archive whose helper is a symbolic link', async () => {
      makeFakePayload(payloadDir);
      const elsewhere = path.join(root, 'elsewhere.app');
      writeFakeBundle(elsewhere);
      const extract = async (_zip: string, into: string) => symlinkSync(elsewhere, path.join(into, HELPER_APP));
      expect(await refusal(installer({ extract }).install())).toMatch(/holds something other than the helper/);
      expect(existsSync(dest)).toBe(false);
      expect(existsSync(elsewhere)).toBe(true);
    });
  });

  it('a MuxCode with no team (ad hoc) can tell no helper from another, so it installs nothing', async () => {
    makeFakePayload(payloadDir);
    expect(await refusal(installer({ ownTeam: async () => undefined }).install())).toBe(NO_TEAM_INSTALL_MESSAGE);
    expect(existsSync(dest)).toBe(false);
  });

  describe('never follows a symbolic link', () => {
    it('at the destination: refused, and neither the link nor what it points at is touched', async () => {
      makeFakePayload(payloadDir);
      mkdirSync(installDir);
      const target = path.join(root, 'target.app');
      writeFakeBundle(target, { version: '0.0.9', cdhash: cdhashOf('helper 0.0.9') });   // even a stale copy of ours
      symlinkSync(target, dest);
      expect(await installer().check()).toEqual({ state: 'blocked', message: installMessages.destinationLink(WHERE) });
      expect(await refusal(installer().install())).toBe(installMessages.destinationLink(WHERE));
      expect(await refusal(installer().verifyForLaunch())).toBe(installMessages.destinationLink(WHERE));
      expect(await refusal(installer().remove())).toBe(installMessages.destinationLink(WHERE));
      expect(lstatSync(dest).isSymbolicLink()).toBe(true);
      expect(fakeCodeAt(target)).toMatchObject({ version: '0.0.9' });
      expect(trashed).toEqual([]);
      expect(tcc).toEqual([]);
    });

    it('at ~/Applications: refused, and nothing is written through it', async () => {
      makeFakePayload(payloadDir);
      const real = path.join(root, 'real-apps');
      mkdirSync(real);
      symlinkSync(real, installDir);
      expect(await installer().check()).toEqual({ state: 'blocked', message: installMessages.applicationsLink('~/Applications') });
      expect(await refusal(installer().install())).toBe(installMessages.applicationsLink('~/Applications'));
      expect(readdirSync(real)).toEqual([]);
    });
  });

  it('refuses a ~/Applications anyone can change', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    chmodSync(installDir, 0o777);
    expect(await refusal(installer().install())).toBe(installMessages.applicationsNotYours('~/Applications'));
    expect(existsSync(dest)).toBe(false);
  });

  it('refuses a ~/Applications its group can change: every local user of a Mac is in staff', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    chmodSync(installDir, 0o775);
    expect(await installer().check()).toEqual({ state: 'blocked', message: installMessages.applicationsNotYours('~/Applications') });
    expect(await refusal(installer().install())).toBe(installMessages.applicationsNotYours('~/Applications'));
    expect(existsSync(dest)).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it('refuses a ~/Applications on another disk than the home folder, and writes nothing there', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    const real = lstatSync(installDir).dev;
    const elsewhere = (p: string) => (p === home ? real + 1 : real);   // the home is on one volume, ~/Applications on another
    expect(await installer({}, '0.1.0', elsewhere).check()).toEqual({ state: 'blocked', message: installMessages.applicationsOtherVolume('~/Applications') });
    expect(await refusal(installer({}, '0.1.0', elsewhere).install())).toBe(installMessages.applicationsOtherVolume('~/Applications'));
    expect(await refusal(installer({}, '0.1.0', elsewhere).verifyForLaunch())).toBe(installMessages.applicationsOtherVolume('~/Applications'));
    expect(readdirSync(installDir)).toEqual([]);
    // The same volume as the home folder is fine.
    expect((await installer({}, '0.1.0', () => real).install()).state).toBe('current');
  });

  it('refuses a ~/Applications that belongs to someone else', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    const other = new HelperInstaller({
      plan: { payloadDir, installDir, signing: 'fake' }, bundleId: 'app.muxcode.computer', appName: HELPER_APP, appVersion: '0.1.0',
      deps: deps(), home, uid: (process.getuid?.() ?? 501) + 1,
    });
    expect(await refusal(other.install())).toBe(installMessages.applicationsNotYours('~/Applications'));
  });

  describe('a different app already there: refused and explained, never replaced, opened or removed', () => {
    const others: [string, (p: string) => void][] = [
      ['signed by another team', (p) => writeFakeBundle(p, { team: 'ZZZZZ99999' })],
      ['another identifier', (p) => writeFakeBundle(p, { identifier: 'com.example.helper' })],
      ['not signed', (p) => writeFakeBundle(p, { valid: false })],
      ['with no signature at all', (p) => mkdirSync(path.join(p, 'Contents'), { recursive: true })],
      ['a plain file', (p) => writeFileSync(p, 'not an app')],
    ];
    for (const [what, make] of others) {
      it(what, async () => {
        makeFakePayload(payloadDir);
        mkdirSync(installDir);
        make(dest);
        const snapshot = JSON.stringify(readdirSync(installDir, { recursive: true }));
        expect(await installer().check()).toEqual({ state: 'foreign', message: installMessages.foreign(WHERE) });
        expect(await refusal(installer().install())).toBe(installMessages.foreign(WHERE));
        expect(await refusal(installer().verifyForLaunch())).toBe(installMessages.foreign(WHERE));
        expect(await refusal(installer().remove())).toBe(installMessages.foreign(WHERE));
        expect(JSON.stringify(readdirSync(installDir, { recursive: true }))).toBe(snapshot);
        expect(trashed).toEqual([]);
        expect(tcc).toEqual([]);
      });
    }
  });

  describe('an interrupted install leaves no half app', () => {
    it('extraction failing half way: nothing at the destination, the temporary folder gone', async () => {
      makeFakePayload(payloadDir);
      const extract = async (_zip: string, into: string) => {
        mkdirSync(path.join(into, HELPER_APP, 'Contents', 'MacOS'), { recursive: true });
        writeFileSync(path.join(into, HELPER_APP, 'Contents', 'Info.plist'), '<plist');
        throw new Error('disk full');
      };
      expect(await refusal(installer({ extract }).install())).toMatch(/couldn't install the helper at .*disk full/);
      expect(existsSync(dest)).toBe(false);
      expect(leftovers()).toEqual([]);
    });

    it('extraction failing while replacing a stale copy: the old helper stays whole', async () => {
      makeFakePayload(payloadDir);
      mkdirSync(installDir);
      writeFakeBundle(dest, { version: '0.0.9', cdhash: cdhashOf('helper 0.0.9') });
      const extract = async () => {
        throw new Error('killed');
      };
      await refusal(installer({ extract }).install());
      expect(fakeCodeAt(dest)).toMatchObject({ version: '0.0.9' });
      expect(leftovers()).toEqual([]);
    });

    it('a swap that cannot happen (the folder turned read-only): the old helper stays in place', async () => {
      makeFakePayload(payloadDir);
      mkdirSync(installDir);
      writeFakeBundle(dest, { version: '0.0.9', cdhash: cdhashOf('helper 0.0.9') });
      const real = deps();
      const extract = async (zip: string, into: string) => {
        await real.extract(zip, into);
        chmodSync(installDir, 0o555);   // nothing can be renamed in or out now
      };
      expect(await refusal(installer({ extract }).install())).toMatch(/couldn't install the helper/);
      chmodSync(installDir, 0o755);
      expect(fakeCodeAt(dest)).toMatchObject({ version: '0.0.9' });
    });

    it('a different app dropped at the destination while the payload was being verified is put back untouched, never deleted', async () => {
      makeFakePayload(payloadDir);
      mkdirSync(installDir);
      writeFakeBundle(dest, { version: '0.0.9', cdhash: cdhashOf('helper 0.0.9') });   // a stale copy of ours: the check says 'stale'
      const real = deps();
      const extract = async (zip: string, into: string) => {
        await real.extract(zip, into);
        // Meanwhile another process moves our stale copy away and puts its own app at the same path.
        renameSync(dest, path.join(root, 'moved-away.app'));
        writeFakeBundle(dest, { identifier: 'com.example.other', team: 'ZZZZZ99999' });
        writeFileSync(path.join(dest, 'Contents', 'their-data'), 'not ours');
      };
      expect(await refusal(installer({ extract }).install())).toBe(installMessages.foreign(WHERE));
      expect(fakeCodeAt(dest)).toMatchObject({ identifier: 'com.example.other' });
      expect(readFileSync(path.join(dest, 'Contents', 'their-data'), 'utf8')).toBe('not ours');
      expect(leftovers()).toEqual([]);
    });

    it('a replaced copy that no longer proves ours is kept aside for the owner, never deleted', async () => {
      makeFakePayload(payloadDir);
      mkdirSync(installDir);
      writeFakeBundle(dest, { version: '0.0.9', cdhash: cdhashOf('helper 0.0.9') });
      writeFileSync(path.join(dest, 'Contents', 'old-marker'), 'from 0.0.9');
      const real = deps();
      // The old copy verifies as ours when it is checked, and not once it has been moved aside (it changed in between).
      const signedBy: InstallerDeps['signedBy'] = async (bundle, id, team) => !bundle.includes('replaced-') && real.signedBy(bundle, id, team);
      expect((await installer({ signedBy }).install()).state).toBe('current');
      const kept = leftovers();
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatch(/^MuxCode Computer Helper \(kept .+\)$/);
      expect(readFileSync(path.join(installDir, kept[0], `replaced-${HELPER_APP}`, 'Contents', 'old-marker'), 'utf8')).toBe('from 0.0.9');
      // A later install does not take it for its own leftovers.
      writeFakeBundle(dest, { version: '0.0.8', cdhash: cdhashOf('helper 0.0.8') });
      expect((await installer().install()).state).toBe('current');
      expect(leftovers()).toEqual(kept);
    });

    it('what a crash left behind (a temporary folder with half an app) is removed by the next install', async () => {
      makeFakePayload(payloadDir);
      mkdirSync(installDir);
      const crashed = path.join(installDir, `${INSTALL_TEMP_PREFIX}abc123`);
      mkdirSync(path.join(crashed, HELPER_APP, 'Contents'), { recursive: true });
      const outside = path.join(root, 'outside');
      mkdirSync(outside);
      writeFileSync(path.join(outside, 'keep'), 'mine');
      symlinkSync(outside, path.join(installDir, `${INSTALL_TEMP_PREFIX}link`));
      // A half app is never mistaken for an installed one.
      expect((await installer().check()).state).toBe('missing');
      expect((await installer().install()).state).toBe('current');
      expect(leftovers()).toEqual([]);
      expect(readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('mine');   // the link was removed, never followed
    });
  });
});

describe('check: a destination that changes while it is read', () => {
  it('is looked at again: this MuxCode’s own swap in between is not taken for a stranger', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    writeFakeBundle(dest, { version: '0.0.9', cdhash: cdhashOf('helper 0.0.9') });
    const real = deps();
    let swapped = false;
    const signedBy: InstallerDeps['signedBy'] = async (bundle, id, team) => {
      const ok = await real.signedBy(bundle, id, team);
      if (!swapped) {
        swapped = true;   // the copy is replaced by a whole new folder right after its signature was read
        renameSync(dest, path.join(root, 'old.app'));
        writeFakeBundle(dest);
      }
      return ok;
    };
    expect((await installer({ signedBy }).check()).state).toBe('current');
  });

  it('one that keeps changing is not proven ours', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    writeFakeBundle(dest);
    const real = deps();
    let n = 0;
    const signedBy: InstallerDeps['signedBy'] = async (bundle, id, team) => {
      const ok = await real.signedBy(bundle, id, team);
      renameSync(dest, path.join(root, `gone-${n++}.app`));
      writeFakeBundle(dest);
      return ok;
    };
    expect(await installer({ signedBy }).check()).toEqual({ state: 'foreign', message: installMessages.foreign(WHERE) });
  });
});

describe('verifyForLaunch: before every launch', () => {
  it('passes the copy it installed and names its cdhash', async () => {
    const { manifest } = makeFakePayload(payloadDir);
    await installer().install();
    expect(await installer().verifyForLaunch()).toEqual({ cdhash: manifest.cdhash });
  });

  it('refuses when nothing is installed, and says how to install it', async () => {
    makeFakePayload(payloadDir);
    expect(await refusal(installer().verifyForLaunch())).toBe(installMessages.notInstalled(WHERE));
  });

  it('refuses a copy changed since it was installed', async () => {
    makeFakePayload(payloadDir);
    await installer().install();
    const code = fakeCodeAt(dest);
    for (const [change, message] of [
      [{ runtime: false }, /it has no hardened runtime/],
      [{ cdhash: cdhashOf('patched') }, /not the build this MuxCode was made with/],
      [{ version: '0.0.9' }, /it is version 0\.0\.9/],
    ] as const) {
      writeFileSync(path.join(dest, 'Contents', 'fake-code.json'), JSON.stringify({ ...code, ...change }));
      const text = await refusal(installer().verifyForLaunch());
      expect(text).toMatch(/^The helper at ~\/Applications\/MuxCode Computer Helper\.app isn't the one this MuxCode installed/);
      expect(text).toMatch(message);
    }
    writeFileSync(path.join(dest, 'Contents', 'fake-code.json'), JSON.stringify({ ...code, valid: false }));
    expect(await refusal(installer().verifyForLaunch())).toBe(installMessages.foreign(WHERE));
  });
});

describe('remove', () => {
  it('clears every permission the helper was given — its own id, never MuxCode’s — then moves it to the Trash', async () => {
    makeFakePayload(payloadDir);
    await installer().install();
    expect(await installer().remove()).toEqual({ removed: true, tccReset: true });
    expect(trashed).toEqual([dest]);
    expect(existsSync(dest)).toBe(false);
    // All services (Screen Recording, and Accessibility / Input Monitoring if the owner gave them): each is held against the helper's
    // identifier + team, so one left behind would come back with the next install.
    expect(tcc).toEqual([['reset', 'All', 'app.muxcode.computer']]);
    expect((await installer().check()).state).toBe('missing');
  });

  it('clears the permissions BEFORE the Trash: tccutil resolves the id through LaunchServices, which a trashed helper may no longer be', async () => {
    makeFakePayload(payloadDir);
    await installer().install();
    const order: string[] = [];
    const r = await installer({
      resetPermissions: async (id) => {
        order.push(existsSync(dest) ? 'tccutil (installed)' : 'tccutil (already gone)');
        tcc.push(tccResetArgs(id));
      },
      trash: async (p) => {
        order.push('trash');
        rmSync(p, { recursive: true, force: true });
      },
    }).remove();
    expect(r).toEqual({ removed: true, tccReset: true });
    expect(order).toEqual(['tccutil (installed)', 'trash']);
  });

  it('never trashes an app that took the helper’s place after it was checked', async () => {
    makeFakePayload(payloadDir);
    await installer().install();
    const r = installer({
      resetPermissions: async () => {
        // Between the check and the Trash, another process swaps in an app of its own.
        renameSync(dest, path.join(root, 'ours-moved.app'));
        writeFakeBundle(dest, { identifier: 'com.example.other', team: 'ZZZZZ99999' });
      },
    }).remove();
    expect(await refusal(r)).toBe(installMessages.foreign(WHERE));
    expect(trashed).toEqual([]);
    expect(fakeCodeAt(dest)).toMatchObject({ identifier: 'com.example.other' });
  });

  it('removes a stale copy of ours too', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    writeFakeBundle(dest, { version: '0.0.9', cdhash: cdhashOf('helper 0.0.9') });
    expect((await installer().remove()).removed).toBe(true);
    expect(existsSync(dest)).toBe(false);
  });

  it('with nothing installed, only clears the entry', async () => {
    makeFakePayload(payloadDir);
    expect(await installer().remove()).toEqual({ removed: false, tccReset: true });
    expect(trashed).toEqual([]);
  });

  it('the tccutil step refuses every id but the helper’s', async () => {
    const real = fakeInstallerDeps({ team: FAKE_TEAM, env: () => ({}), trash: async () => undefined });
    for (const id of ['app.muxcode', 'app.muxcode.computer.dev', 'com.apple.Terminal', 'app.muxcode.computer ']) {
      await expect(real.resetPermissions(id)).rejects.toThrow(/only ever run for the computer helper/);
    }
    expect([...TCC_RESETTABLE]).toEqual(['app.muxcode.computer']);
    expect(tccResetArgs('app.muxcode.computer')).toEqual(['reset', 'All', 'app.muxcode.computer']);
  });

  it('a failed tccutil still removes the helper, and says the permissions were not cleared', async () => {
    makeFakePayload(payloadDir);
    await installer().install();
    const r = await installer({ resetPermissions: async () => { throw new Error('No such bundle identifier (-10814)'); } }).remove();
    expect(r).toEqual({ removed: true, tccReset: false });
    expect(existsSync(dest)).toBe(false);
  });
});
