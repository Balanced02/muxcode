// Installing MuxCode Computer Helper where macOS treats it as an app of its own (docs/ARCHITECTURE.md §5.21, TF 5.17).
//
// Why it is not run from inside MuxCode.app: measured on 2026-09-27, a helper at MuxCode.app/Contents/Helpers — launched with
// `open -g -j`, its parent launchd, its own responsible process — raised the Screen Recording prompt as "MuxCode": TCC attributes an app
// nested in another app's bundle to the OUTER app. A standalone copy in ~/Applications, launched the same way, was attributed to
// itself. So MuxCode.app carries the signed helper only as a PAYLOAD (Contents/Resources/computer-helper/<name>.app.zip, which
// LaunchServices never registers and nothing runs in place, plus manifest.json: its identifier, version and cdhash, written by
// build/sign.cjs after it signed the helper and sealed by MuxCode's own signature), and this module installs it to
// ~/Applications/MuxCode Computer Helper.app:
//
//   1. ~/Applications is created when missing; it must be a real folder (never a symbolic link), owned by this user, writable by no
//      one else (not by its group either: every local user is in `staff`), and on the same volume as the home folder (a disk mounted
//      there can be changed away from this Mac, and one mounted ignoring ownership reports every file as this user's). The destination
//      is never followed either: a symbolic link there is refused, and so is anything that is not a valid signature of
//      `app.muxcode.computer` by MuxCode's own team — MuxCode never replaces, opens or trashes what it cannot prove is its own helper.
//   2. The payload is extracted into a temporary folder INSIDE ~/Applications (same volume, so the move below is one rename(2)),
//      `.MuxCode Computer Helper.installing-XXXXXX`, 0700.
//   3. The extracted copy is verified: exactly one bundle, a real folder; `codesign --verify --strict` against `anchor apple generic and
//      identifier "app.muxcode.computer" and certificate leaf[subject.OU] = "<MuxCode's team>"`; the identifier, the hardened runtime,
//      the version (MuxCode's own) and the cdhash (the manifest's).
//   4. Only then is it renamed into place: a stale copy of ours is first renamed aside into the temporary folder, and put back if the
//      second rename fails. The destination therefore holds the old helper, nothing, or the whole new one — never half an app. What is
//      moved aside must be the very folder the check proved ours (its device and inode, before and after the move): anything that took
//      its place while the payload was being verified is put back untouched and refused, never deleted. The temporary folder is
//      removed on every path; one left by a crash is removed by the next install.
//
// The designated requirement stays identifier + team (a Developer ID's DR), so a Screen Recording grant survives every update.
// Main re-verifies the installed copy before every launch (verifyForLaunch) and pins the listener to its cdhash (peercheck.ts).
//
// No electron import; the signature reads, the extraction, the Trash and tccutil are InstallerDeps (installerDeps.ts), so tests run
// the real logic against a test double of codesign and never touch a real ~/Applications.

import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, type Stats } from 'node:fs';
import path from 'node:path';

/** Where a packaged MuxCode keeps the payload: Contents/Resources/<PAYLOAD_DIR>/{PAYLOAD_ZIP, PAYLOAD_MANIFEST}. */
export const PAYLOAD_DIR = 'computer-helper';
export const PAYLOAD_ZIP = 'MuxCode Computer Helper.app.zip';
export const PAYLOAD_MANIFEST = 'manifest.json';
/** The prefix of the temporary folder an install extracts into, inside ~/Applications. */
export const INSTALL_TEMP_PREFIX = '.MuxCode Computer Helper.installing-';

/** What build/sign.cjs wrote beside the payload, after signing the helper and before zipping it. */
export interface HelperManifest {
  identifier: string;
  version: string;
  /** The signed helper's cdhash (40 hex characters), as `codesign -dvvv` prints it. */
  cdhash: string;
  /** The unpacked bundle's size on disk (setup's footnote). */
  bytes?: number;
}

/** What a signature says, as `codesign -dvvv` and the bundle's Info.plist report it. The team is compared and never logged. */
export interface CodeFacts {
  identifier?: string;
  teamIdentifier?: string;
  cdhash?: string;
  runtime: boolean;
  /** CFBundleShortVersionString. */
  version?: string;
}

export interface InstallerDeps {
  /**
   * Whether the bundle at `bundlePath` has a valid signature (`codesign --verify --strict`) that satisfies `anchor apple generic and
   * identifier "<identifier>" and certificate leaf[subject.OU] = "<team>"`: an Apple-issued certificate for that team, not a
   * self-signed one that writes any team it likes.
   */
  signedBy(bundlePath: string, identifier: string, team: string): Promise<boolean>;
  describe(bundlePath: string): Promise<CodeFacts | undefined>;
  /** MuxCode's own team, read from its own signature; undefined for an ad-hoc build. */
  ownTeam(): Promise<string | undefined>;
  /** Unzips `zip` into the existing folder `into` (`ditto -x -k`). */
  extract(zip: string, into: string): Promise<void>;
  /** Moves a path to the Trash (Electron's shell.trashItem). */
  trash(target: string): Promise<void>;
  /**
   * `tccutil reset All <bundleId>`: every permission macOS gave that id (Screen Recording, and Accessibility or Input Monitoring if the
   * owner gave them), and nothing of any other app's. Only ever called with the helper's own id, and only from Remove, BEFORE the
   * helper is moved to the Trash: tccutil resolves the id through LaunchServices and refuses one no registered app carries (TF 5.17 N5).
   */
  resetPermissions(bundleId: string): Promise<void>;
}

export interface HelperInstallPlan {
  /** Holds PAYLOAD_ZIP and PAYLOAD_MANIFEST: Contents/Resources/computer-helper (packaged) or MUXCODE_COMPUTER_PAYLOAD (the fake). */
  payloadDir: string;
  /** <home>/Applications. */
  installDir: string;
  /** 'fake': the E2E fake helper's payload; its signatures are read by the test double (installerDeps.ts fakeInstallerDeps) and tccutil is only recorded. */
  signing: 'codesign' | 'fake';
}

export type HelperInstallState = 'missing' | 'current' | 'stale' | 'foreign' | 'blocked';

export type InstallCheck =
  | { state: 'missing' }
  | { state: 'current'; cdhash: string; version?: string }
  | { state: 'stale'; version?: string }
  | { state: 'foreign'; message: string }
  | { state: 'blocked'; message: string };

/** A refusal with the sentence the owner reads. */
export class InstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstallError';
  }
}

export interface HelperInstallerOptions {
  plan: HelperInstallPlan;
  bundleId: string;
  /** "MuxCode Computer Helper.app". */
  appName: string;
  /** MuxCode's own version: the helper's must be the same. */
  appVersion: string;
  deps: InstallerDeps;
  /** The home the destination is shown relative to (`~/Applications/…`). */
  home: string;
  /** process.getuid(); injectable for tests. */
  uid?: number;
  /** The device a path is on (statSync, links followed): ~/Applications must be on its home's. Injectable for tests. */
  deviceOf?: (p: string) => number;
  log?: (line: string) => void;
}

const HEX40 = /^[0-9a-f]{40}$/i;
const TEAM = /^[A-Z0-9]{10}$/;

export const NO_TEAM_INSTALL_MESSAGE =
  "Computer control needs a Developer ID or Apple Development signature: this build of MuxCode is ad-hoc signed, so it can't tell its own helper from anyone else's.";

/** The sentences (tests pin them). `where` is the tilde form of the path, e.g. `~/Applications/MuxCode Computer Helper.app`. */
export const installMessages = {
  applicationsLink: (dir: string) =>
    `${dir} is a symbolic link. MuxCode installs the helper only into a real folder: replace the link with a folder, then try again.`,
  applicationsNotFolder: (dir: string) => `${dir} isn't a folder, so MuxCode can't install the helper there.`,
  applicationsNotYours: (dir: string) =>
    `${dir} belongs to another user or other users can change it, so MuxCode won't install the helper there.`,
  applicationsOtherVolume: (dir: string) =>
    `${dir} is on a different disk from your home folder, so MuxCode won't install the helper there: make it an ordinary folder in your home, then try again.`,
  destinationLink: (where: string) =>
    `${where} is a symbolic link. MuxCode won't install through it or open it: remove the link, then try again.`,
  foreign: (where: string) =>
    `Something that isn't MuxCode's helper is at ${where}: it isn't signed by MuxCode's developer. MuxCode won't replace, open or remove it. Check where it came from and move it to the Trash yourself, then try again.`,
  notInstalled: (where: string) => `MuxCode Computer Helper isn't installed at ${where}. Run setup again to install it.`,
  payload: (why: string) => `The helper inside this MuxCode didn't pass its checks (${why}), so it wasn't installed.`,
  changed: (where: string, why: string) =>
    `The helper at ${where} isn't the one this MuxCode installed (${why}), so MuxCode won't open it. Run setup again to reinstall it.`,
  payloadMissing: 'This MuxCode has no helper to install: its payload is missing or unreadable.',
} as const;

/** `/Users/alex/Applications/X.app` → `~/Applications/X.app` (the form the owner reads). */
export function tildePath(p: string, home: string): string {
  const h = home.replace(/\/+$/, '');
  if (h && (p === h || p.startsWith(`${h}/`))) return `~${p.slice(h.length)}`;
  return p;
}

/** A folder's identity (device and inode): what the install's swap and Remove hold the destination to. */
interface FileId { dev: number; ino: number }
const idOf = (st: Stats): FileId => ({ dev: st.dev, ino: st.ino });
const sameFile = (st: Stats | undefined, id: FileId | undefined): boolean => !!st && !!id && st.dev === id.dev && st.ino === id.ino;

function lstatOrUndefined(p: string): Stats | undefined {
  try {
    return lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Reads and validates the manifest; throws InstallError when it is missing or malformed. */
export function readManifest(payloadDir: string): HelperManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path.join(payloadDir, PAYLOAD_MANIFEST), 'utf8'));
  } catch {
    throw new InstallError(installMessages.payloadMissing);
  }
  const m = raw as Partial<HelperManifest> | null;
  if (!m || typeof m !== 'object' || typeof m.identifier !== 'string' || typeof m.version !== 'string'
    || typeof m.cdhash !== 'string' || !HEX40.test(m.cdhash)) {
    throw new InstallError(installMessages.payloadMissing);
  }
  return {
    identifier: m.identifier, version: m.version, cdhash: m.cdhash.toLowerCase(),
    ...(typeof m.bytes === 'number' && Number.isFinite(m.bytes) && m.bytes > 0 ? { bytes: m.bytes } : {}),
  };
}

export class HelperInstaller {
  private readonly o: HelperInstallerOptions;
  private manifestCache: HelperManifest | undefined;

  constructor(o: HelperInstallerOptions) {
    this.o = o;
  }

  /** <home>/Applications/MuxCode Computer Helper.app */
  get path(): string {
    return path.join(this.o.plan.installDir, this.o.appName);
  }

  /** The destination as the owner reads it. */
  get where(): string {
    return tildePath(this.path, this.o.home);
  }

  private get dirShown(): string {
    return tildePath(this.o.plan.installDir, this.o.home);
  }

  manifest(): HelperManifest {
    this.manifestCache ??= readManifest(this.o.plan.payloadDir);
    return this.manifestCache;
  }

  /** The manifest, or undefined when it is unreadable (getState must never throw). */
  manifestOrUndefined(): HelperManifest | undefined {
    try {
      return this.manifest();
    } catch {
      return undefined;
    }
  }

  /** What is at the destination now, against this MuxCode's payload. Never changes anything. */
  async check(): Promise<InstallCheck> {
    return (await this.inspect()).check;
  }

  /**
   * check(), and for a copy of ours (current or stale) the identity of the folder it verified. A destination that changed while its
   * signature was being read (an install of this MuxCode swapping it, say) is looked at again; one that keeps changing is not proven ours.
   */
  private async inspect(): Promise<{ check: InstallCheck; id?: FileId }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const found = await this.inspectOnce();
      if (found) return found;
    }
    return { check: { state: 'foreign', message: installMessages.foreign(this.where) } };
  }

  /** One look at the destination; undefined when it changed under the look. */
  private async inspectOnce(): Promise<{ check: InstallCheck; id?: FileId } | undefined> {
    const dir = lstatOrUndefined(this.o.plan.installDir);
    if (!dir) return { check: { state: 'missing' } };
    const dirProblem = this.dirProblem(dir);
    if (dirProblem) return { check: { state: 'blocked', message: dirProblem } };
    const dest = lstatOrUndefined(this.path);
    if (!dest) return { check: { state: 'missing' } };
    if (dest.isSymbolicLink()) return { check: { state: 'blocked', message: installMessages.destinationLink(this.where) } };
    if (!dest.isDirectory()) return { check: { state: 'foreign', message: installMessages.foreign(this.where) } };
    const team = await this.o.deps.ownTeam();
    if (!team || !TEAM.test(team)) return { check: { state: 'blocked', message: NO_TEAM_INSTALL_MESSAGE } };
    if (!(await this.o.deps.signedBy(this.path, this.o.bundleId, team))) {
      return { check: { state: 'foreign', message: installMessages.foreign(this.where) } };
    }
    const facts = await this.o.deps.describe(this.path);
    // The folder the signature was read from must still be the one looked at first: one swapped in meanwhile is not proven ours.
    if (!sameFile(lstatOrUndefined(this.path), idOf(dest))) return undefined;
    const manifest = this.manifestOrUndefined();
    const cdhash = facts?.cdhash?.toLowerCase();
    if (manifest && facts && cdhash === manifest.cdhash && facts.runtime && facts.identifier === this.o.bundleId && facts.version === this.o.appVersion) {
      return { check: { state: 'current', cdhash, version: facts.version }, id: idOf(dest) };
    }
    return { check: { state: 'stale', ...(facts?.version ? { version: facts.version } : {}) }, id: idOf(dest) };
  }

  /**
   * Installs the payload (or replaces a stale copy of ours) atomically; a current copy is left alone. Resolves with the check that
   * now holds ('current'); throws InstallError with the sentence when it refuses or fails. Nothing is left half done.
   */
  async install(): Promise<InstallCheck> {
    const manifest = this.manifest();
    if (manifest.identifier !== this.o.bundleId) throw new InstallError(installMessages.payload(`it is signed as ${manifest.identifier}`));
    if (manifest.version !== this.o.appVersion) {
      throw new InstallError(installMessages.payload(`it is version ${manifest.version}, and MuxCode is ${this.o.appVersion}`));
    }
    const team = await this.o.deps.ownTeam();
    if (!team || !TEAM.test(team)) throw new InstallError(NO_TEAM_INSTALL_MESSAGE);

    this.prepareInstallDir();
    const inspected = await this.inspect();
    const before = inspected.check;
    if (before.state === 'current') return before;
    if (before.state === 'foreign' || before.state === 'blocked') throw new InstallError(before.message);
    this.removeLeftovers();

    const temp = mkdtempSync(path.join(this.o.plan.installDir, INSTALL_TEMP_PREFIX));
    /** Set when something not proven ours sits in the temporary folder and could not be put back: that folder is then kept. */
    let keepTemp = false;
    try {
      await this.o.deps.extract(path.join(this.o.plan.payloadDir, PAYLOAD_ZIP), temp);
      const entries = readdirSync(temp);
      const extracted = path.join(temp, this.o.appName);
      const st = lstatOrUndefined(extracted);
      if (entries.length !== 1 || !st || st.isSymbolicLink() || !st.isDirectory()) {
        throw new InstallError(installMessages.payload('the archive holds something other than the helper'));
      }
      const why = await this.problemWith(extracted, team, manifest);
      if (why) throw new InstallError(installMessages.payload(why));

      // The swap. The destination is looked at again right before it: never a link, and still the very folder the check above proved
      // ours (a stale copy) — verifying the payload takes seconds, and whatever another process put there meanwhile is not ours.
      const dest = lstatOrUndefined(this.path);
      let aside: string | undefined;
      if (dest) {
        if (dest.isSymbolicLink()) throw new InstallError(installMessages.destinationLink(this.where));
        if (before.state !== 'stale' || !dest.isDirectory() || !sameFile(dest, inspected.id)) throw new InstallError(installMessages.foreign(this.where));
        aside = path.join(temp, `replaced-${this.o.appName}`);
        renameSync(this.path, aside);
        // rename(2) moves whatever is at the path at that instant: what moved must still be that folder. If not, it goes back untouched.
        if (!sameFile(lstatOrUndefined(aside), inspected.id)) {
          try {
            renameSync(aside, this.path);
          } catch {
            keepTemp = true;
            this.o.log?.(`[computer helper] something replaced ${this.where} during the install and could not be put back`);
          }
          throw new InstallError(installMessages.foreign(this.where));
        }
      }
      try {
        renameSync(extracted, this.path);
      } catch (e) {
        if (aside) {
          try {
            renameSync(aside, this.path);
          } catch {
            // The old copy (ours: same folder as checked) goes with the temporary folder; the destination is empty, and setup installs
            // the helper again.
          }
        }
        throw e;
      }
      // Only what is still provably ours is deleted with the temporary folder: a copy that no longer verifies is kept for the owner.
      if (aside && !(await this.o.deps.signedBy(aside, this.o.bundleId, team))) keepTemp = true;
      this.o.log?.(`[computer helper] installed ${manifest.version} at ${this.where}${aside ? ' (replaced an older copy)' : ''}`);
    } catch (e) {
      if (e instanceof InstallError) throw e;
      throw new InstallError(`MuxCode couldn't install the helper at ${this.where}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (keepTemp) this.keepAside(temp);
      else this.removeQuietly(temp);
    }
    const after = await this.check();
    if (after.state !== 'current') throw new InstallError(installMessages.changed(this.where, 'it changed while it was installed'));
    return after;
  }

  /**
   * Right before every launch: the installed copy must still be a real folder, validly signed by MuxCode's team as the helper, with
   * the hardened runtime, this MuxCode's version and the payload's cdhash. Resolves with that cdhash (main pins the listener to it);
   * throws InstallError otherwise.
   */
  async verifyForLaunch(): Promise<{ cdhash: string }> {
    const manifest = this.manifest();
    const team = await this.o.deps.ownTeam();
    if (!team || !TEAM.test(team)) throw new InstallError(NO_TEAM_INSTALL_MESSAGE);
    const dir = lstatOrUndefined(this.o.plan.installDir);
    const dirProblem = dir ? this.dirProblem(dir) : undefined;
    if (dirProblem) throw new InstallError(dirProblem);
    const dest = lstatOrUndefined(this.path);
    if (!dest) throw new InstallError(installMessages.notInstalled(this.where));
    if (dest.isSymbolicLink()) throw new InstallError(installMessages.destinationLink(this.where));
    if (!dest.isDirectory()) throw new InstallError(installMessages.foreign(this.where));
    if (!(await this.o.deps.signedBy(this.path, this.o.bundleId, team))) throw new InstallError(installMessages.foreign(this.where));
    const why = await this.problemWith(this.path, team, manifest, true);
    if (why) throw new InstallError(installMessages.changed(this.where, why));
    return { cdhash: manifest.cdhash };
  }

  /**
   * Remove the helper (Settings): clears every permission macOS gave the helper (`tccutil reset All app.muxcode.computer`: the helper's
   * own id, never MuxCode's), then moves our own helper to the Trash. Refuses — touching nothing — when what is there is not provably
   * ours. 'missing': nothing was there to move (the permissions are still cleared). `tccReset` false: tccutil failed, and the owner
   * has to take the helper off System Settings' lists by hand.
   */
  async remove(): Promise<{ removed: boolean; tccReset: boolean }> {
    const { check: found, id } = await this.inspect();
    if (found.state === 'foreign' || found.state === 'blocked') throw new InstallError(found.message);
    // The permissions first, while the helper is still where LaunchServices registered it: tccutil resolves the id through
    // LaunchServices and refuses one no registered app carries (TF 5.17 N5), which a helper already in the Trash may no longer be.
    let tccReset = false;
    try {
      await this.o.deps.resetPermissions(this.o.bundleId);
      tccReset = true;
    } catch (e) {
      this.o.log?.(`[computer helper] tccutil reset failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    let removed = false;
    if (found.state === 'current' || found.state === 'stale') {
      // Still the very folder the check proved ours: one swapped in since is not ours to trash.
      if (!sameFile(lstatOrUndefined(this.path), id)) throw new InstallError(installMessages.foreign(this.where));
      await this.o.deps.trash(this.path);
      if (lstatOrUndefined(this.path)) throw new InstallError(`MuxCode couldn't move ${this.where} to the Trash.`);
      removed = true;
      this.o.log?.(`[computer helper] moved ${this.where} to the Trash`);
    }
    return { removed, tccReset };
  }

  // ------------------------------------------------------------------------------------------ internals

  /**
   * Why ~/Applications can't be used, or undefined. Never follows a link. Writable by its group counts as writable by others: every
   * local user of a Mac is in `staff`. Another volume than the home folder's is refused too: such a disk can be changed away from this
   * Mac, and one mounted ignoring ownership reports every file as this user's, which would void the owner check.
   */
  private dirProblem(st: Stats): string | undefined {
    if (st.isSymbolicLink()) return installMessages.applicationsLink(this.dirShown);
    if (!st.isDirectory()) return installMessages.applicationsNotFolder(this.dirShown);
    const uid = this.o.uid ?? process.getuid?.();
    if ((uid !== undefined && st.uid !== uid) || (st.mode & 0o022) !== 0) return installMessages.applicationsNotYours(this.dirShown);
    let homeDev: number | undefined;
    try {
      homeDev = (this.o.deviceOf ?? ((p: string) => statSync(p).dev))(path.dirname(this.o.plan.installDir));
    } catch {
      homeDev = undefined;
    }
    if (homeDev === undefined || homeDev !== st.dev) return installMessages.applicationsOtherVolume(this.dirShown);
    return undefined;
  }

  /** ~/Applications, made when missing (0755, like the one macOS makes), and checked. */
  private prepareInstallDir(): void {
    let st = lstatOrUndefined(this.o.plan.installDir);
    if (!st) {
      try {
        mkdirSync(this.o.plan.installDir, { mode: 0o755 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw new InstallError(`MuxCode couldn't create ${this.dirShown}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      st = lstatOrUndefined(this.o.plan.installDir);
    }
    const problem = st ? this.dirProblem(st) : installMessages.applicationsNotFolder(this.dirShown);
    if (problem) throw new InstallError(problem);
  }

  /** What is wrong with a copy (the extracted payload, or the installed helper), or undefined. */
  private async problemWith(bundle: string, team: string, manifest: HelperManifest, signedChecked = false): Promise<string | undefined> {
    const facts = await this.o.deps.describe(bundle);
    if (!facts) return "it isn't signed";
    if (facts.identifier !== this.o.bundleId) return `it is signed as ${facts.identifier ?? 'nothing'}`;
    if (!signedChecked && !(await this.o.deps.signedBy(bundle, this.o.bundleId, team))) return "it isn't signed by MuxCode's developer";
    if (!facts.runtime) return 'it has no hardened runtime';
    if (facts.version !== this.o.appVersion) return `it is version ${facts.version ?? 'unknown'}, and MuxCode is ${this.o.appVersion}`;
    if (facts.cdhash?.toLowerCase() !== manifest.cdhash) return 'it is not the build this MuxCode was made with';
    return undefined;
  }

  /** Temporary folders a crashed install left behind (ours by name; a link is unlinked, never followed). */
  private removeLeftovers(): void {
    let names: string[];
    try {
      names = readdirSync(this.o.plan.installDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith(INSTALL_TEMP_PREFIX)) this.removeQuietly(path.join(this.o.plan.installDir, name));
    }
  }

  /**
   * The temporary folder holds something that is not ours and could not be put back (a race with another process): it is renamed out of
   * the leftovers' name, so no later install removes it, and left for the owner.
   */
  private keepAside(temp: string): void {
    const kept = path.join(this.o.plan.installDir, `MuxCode Computer Helper (kept ${path.basename(temp).slice(INSTALL_TEMP_PREFIX.length)})`);
    try {
      renameSync(temp, kept);
      this.o.log?.(`[computer helper] what replaced ${this.where} during the install is kept in ${tildePath(kept, this.o.home)}`);
    } catch (e) {
      this.o.log?.(`[computer helper] couldn't keep ${tildePath(temp, this.o.home)} aside: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private removeQuietly(p: string): void {
    try {
      // rmSync never follows a symbolic link: a link is removed itself, and links inside a folder are unlinked.
      rmSync(p, { recursive: true, force: true });
    } catch (e) {
      this.o.log?.(`[computer helper] couldn't remove ${tildePath(p, this.o.home)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
