// What the helper installer (helperInstall.ts) asks of the system: signatures, the payload's extraction, the Trash and tccutil
// (docs/ARCHITECTURE.md §5.21).
//
// codesignInstallerDeps — the real ones, for a packaged MuxCode: /usr/bin/codesign (a requirement check and a description; attribute
// reads, no keychain), /usr/bin/plutil (the version), /usr/bin/ditto (the zip) and /usr/bin/tccutil, each a child process with the
// env helperChildEnv() builds (ARCHITECTURE §0 rule 3), plus Electron's shell.trashItem. MuxCode's own team is read once from its own
// bundle's signature and kept in memory; it is never logged.
//
// fakeInstallerDeps — the test double, for the E2E fake helper's payload only (MUXCODE_COMPUTER_PAYLOAD, honoured by unpackaged builds
// with MUXCODE_HOME set: helperPaths.ts). A bundle's "signature" is its Contents/fake-code.json ({identifier, team, runtime, cdhash,
// valid, version}); extraction is the real ditto; tccutil is RECORDED in FAKE_HELPER_LOG, never run — a test must never change the
// Mac's privacy database.
//
// tccutil: `tccutil reset All <the helper's id>` — every service (Screen Recording, and Accessibility or Input Monitoring if the owner
// gave the helper those), for that one id. A grant is held against the helper's designated requirement (identifier + team), so one
// Remove left behind would silently come back with the next install — or with any copy of the helper this team ever signed. tccutil
// resolves the id through LaunchServices and exits 64 (OSStatus -10814) for an id no registered app carries (TF 5.17 N5), so Remove
// runs it while the helper is still installed.

import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { CodeFacts, InstallerDeps } from './helperInstall';

const TEAM = /^[A-Z0-9]{10}$/;
const IDENTIFIER = /^[A-Za-z0-9.-]{1,255}$/;

/** The only bundle ids tccutil is ever run for: the release helper's (never MuxCode's). */
export const TCC_RESETTABLE: ReadonlySet<string> = new Set(['app.muxcode.computer']);

/** tccutil's arguments for Remove: every service, for the one id (TCC_RESETTABLE). */
export const tccResetArgs = (bundleId: string): string[] => ['reset', 'All', bundleId];

function run(file: string, args: string[], env: Record<string, string>, timeout = 30_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : -1) : 0;
      resolve({ code, stdout: `${stdout ?? ''}`, stderr: `${stderr ?? ''}` });
    });
  });
}

/** The requirement a helper (or any bundle of ours) must satisfy; undefined for a malformed id or team. */
export function teamRequirement(identifier: string, team: string): string | undefined {
  if (!IDENTIFIER.test(identifier) || !TEAM.test(team)) return undefined;
  return `anchor apple generic and identifier "${identifier}" and certificate leaf[subject.OU] = "${team}"`;
}

/** `codesign -dvvv` output (it writes to stderr) → the fields the installer reads. */
export function parseCodesignDescription(text: string): Omit<CodeFacts, 'version'> {
  const field = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1]?.trim();
  const flags = /^CodeDirectory v=\S+ size=\d+ flags=(0x[0-9a-f]+)/m.exec(text)?.[1];
  const team = field('TeamIdentifier');
  const identifier = field('Identifier');
  const cdhash = field('CDHash');
  return {
    ...(identifier ? { identifier } : {}),
    ...(team && team !== 'not set' ? { teamIdentifier: team } : {}),
    ...(cdhash ? { cdhash: cdhash.toLowerCase() } : {}),
    runtime: flags !== undefined && (Number.parseInt(flags, 16) & 0x10000) !== 0,
  };
}

export interface CodesignDepsOptions {
  /** helperChildEnv(): no inherited CLAUDE*, ANTHROPIC_*, NODE_OPTIONS… */
  env: () => Record<string, string>;
  /** This MuxCode.app (…/MuxCode.app), whose signature names its team. */
  appBundle: string;
  trash: (p: string) => Promise<void>;
  log?: (line: string) => void;
}

export function codesignInstallerDeps(o: CodesignDepsOptions): InstallerDeps {
  let team: Promise<string | undefined> | undefined;
  const describe = async (bundle: string): Promise<CodeFacts | undefined> => {
    const d = await run('/usr/bin/codesign', ['-dvvv', bundle], o.env());
    if (d.code !== 0) return undefined;
    const facts = parseCodesignDescription(`${d.stdout}${d.stderr}`);
    const v = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(bundle, 'Contents', 'Info.plist')], o.env());
    const version = v.code === 0 ? v.stdout.trim() : undefined;
    return { ...facts, ...(version ? { version } : {}) };
  };
  return {
    async signedBy(bundle, identifier, t) {
      const requirement = teamRequirement(identifier, t);
      if (!requirement) return false;
      const r = await run('/usr/bin/codesign', ['--verify', '--strict', '--deep', '--test-requirement', `=${requirement}`, bundle], o.env());
      return r.code === 0;
    },
    describe,
    ownTeam() {
      team ??= describe(o.appBundle).then((f) => (f?.teamIdentifier && TEAM.test(f.teamIdentifier) ? f.teamIdentifier : undefined));
      return team;
    },
    async extract(zip, into) {
      const r = await run('/usr/bin/ditto', ['-x', '-k', '--norsrc', '--noextattr', '--noqtn', zip, into], o.env(), 60_000);
      if (r.code !== 0) throw new Error(`ditto could not unpack the helper (${r.stderr.trim() || r.code})`);
    },
    trash: (p) => o.trash(p),
    async resetPermissions(bundleId) {
      if (!TCC_RESETTABLE.has(bundleId)) throw new Error(`tccutil is only ever run for the computer helper, not ${bundleId}`);
      const r = await run('/usr/bin/tccutil', tccResetArgs(bundleId), o.env());
      if (r.code !== 0) throw new Error(`tccutil reset failed (${r.stderr.trim() || r.code})`);
    },
  };
}

/** What a fake bundle's Contents/fake-code.json says (tests/fixtures/fake-helper-payload.mjs writes it). */
interface FakeCode { identifier?: string; team?: string | null; runtime?: boolean; cdhash?: string; valid?: boolean; version?: string }

function fakeCode(bundle: string): FakeCode | undefined {
  try {
    const v = JSON.parse(readFileSync(path.join(bundle, 'Contents', 'fake-code.json'), 'utf8')) as unknown;
    return v && typeof v === 'object' ? (v as FakeCode) : undefined;
  } catch {
    return undefined;
  }
}

export interface FakeDepsOptions {
  /** The team this "MuxCode" signs with (FAKE_SIGNING_TEAM, a placeholder). */
  team: string | undefined;
  env: () => Record<string, string>;
  trash: (p: string) => Promise<void>;
  /** FAKE_HELPER_LOG: tccutil is recorded here as {event: 'tccutil', args}. */
  logFile?: string;
}

export function fakeInstallerDeps(o: FakeDepsOptions): InstallerDeps {
  const real = codesignInstallerDeps({ env: o.env, appBundle: '/nonexistent', trash: o.trash });
  return {
    async signedBy(bundle, identifier, team) {
      const c = fakeCode(bundle);
      return !!c && c.valid !== false && c.identifier === identifier && !!c.team && c.team === team;
    },
    async describe(bundle) {
      const c = fakeCode(bundle);
      if (!c) return undefined;
      return {
        ...(c.identifier ? { identifier: c.identifier } : {}),
        ...(c.team ? { teamIdentifier: c.team } : {}),
        ...(c.cdhash ? { cdhash: c.cdhash.toLowerCase() } : {}),
        runtime: c.runtime === true,
        ...(c.version ? { version: c.version } : {}),
      };
    },
    ownTeam: async () => o.team,
    extract: (zip, into) => real.extract(zip, into),
    trash: (p) => o.trash(p),
    async resetPermissions(bundleId) {
      if (!TCC_RESETTABLE.has(bundleId)) throw new Error(`tccutil is only ever run for the computer helper, not ${bundleId}`);
      if (o.logFile) appendFileSync(o.logFile, `${JSON.stringify({ t: Date.now(), pid: process.pid, event: 'tccutil', args: tccResetArgs(bundleId) })}\n`);
    },
  };
}

/** The team the E2E fake's "MuxCode" and its payload are signed with (a placeholder; tests/fixtures/fake-helper-payload.mjs). */
export const FAKE_SIGNING_TEAM = 'ABCDE12345';

/**
 * The deps for an install plan: the test double for the fake's payload (an unpackaged build with MUXCODE_HOME only, helperPaths.ts),
 * codesign for a packaged MuxCode. `appBundle` is this MuxCode.app (process.execPath's bundle).
 */
export function defaultInstallDeps(plan: { signing: 'codesign' | 'fake' }, o: {
  env: () => Record<string, string>; trash: (p: string) => Promise<void>; appBundle: string; fakeLog?: string; log?: (line: string) => void;
}): InstallerDeps {
  if (plan.signing === 'fake') {
    return fakeInstallerDeps({ team: FAKE_SIGNING_TEAM, env: o.env, trash: o.trash, ...(o.fakeLog ? { logFile: o.fakeLog } : {}) });
  }
  return codesignInstallerDeps({ env: o.env, appBundle: o.appBundle, trash: o.trash, ...(o.log ? { log: o.log } : {}) });
}
