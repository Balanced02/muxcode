// Which computer helper main talks to, and where (docs/ARCHITECTURE.md §5.21, TF 5.17). Pure but for two reads (a file-exists check and
// `getconf`), both injectable.
//
// Packaged: the helper runs from ~/Applications/MuxCode Computer Helper.app — a standalone app, NEVER from inside MuxCode.app, because
// TCC attributes an app nested in another app's bundle to the outer app (measured 2026-09-27: a helper in MuxCode.app/Contents/Helpers
// raised the Screen Recording prompt as "MuxCode"; TF 5.17). MuxCode.app carries it only as a payload,
// Contents/Resources/computer-helper/{MuxCode Computer Helper.app.zip, manifest.json}, which setup installs (helperInstall.ts), and
// muxcode-peercheck stays in Contents/Helpers (a plain tool main runs, needing no permission). Nothing in the environment changes any of
// that. Unpackaged, in this order:
//   1. MUXCODE_COMPUTER_HELPER=fake:<path>: the fake helper (tests/fixtures/fake-computer-helper.mjs), which main SPAWNS (it needs no
//      TCC) on MUXCODE_COMPUTER_SOCKET, with FAKE_HELPER_WORLD and FAKE_HELPER_LOG passed through. With MUXCODE_COMPUTER_PAYLOAD=<dir>
//      AND MUXCODE_HOME set, it also has an install step, exactly as a release helper does, into <MUXCODE_HOME>/Applications with the
//      test double of codesign (installerDeps.ts) — never the owner's own ~/Applications: without MUXCODE_HOME there is no install
//      plan. Like MUXCODE_KEYCHAIN_FILE, a packaged build ignores all of them.
//   2. the dev helper, if `npm run helper:dev` built one: native/computer-helper/dist/dev/MuxCode Computer Helper (Dev).app, run in
//      place — dist/dev is a plain folder, not inside any app bundle, so macOS attributes it to itself (its own TCC identity);
//   3. otherwise nothing, with the sentence that says how to build it.
// The socket is $(getconf DARWIN_USER_TEMP_DIR)<bundle id>/ctl.sock — the helper binds that same path from its own bundle id.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PAYLOAD_DIR, PAYLOAD_MANIFEST, PAYLOAD_ZIP, type HelperInstallPlan } from './helperInstall';

export const HELPER_BUNDLE_ID = 'app.muxcode.computer';
export const HELPER_DEV_BUNDLE_ID = 'app.muxcode.computer.dev';
export const HELPER_APP_NAME = 'MuxCode Computer Helper.app';
export const HELPER_DEV_APP_NAME = 'MuxCode Computer Helper (Dev).app';
export const HELPER_EXECUTABLE = 'MuxCodeComputerHelper';
export const PEERCHECK_NAME = 'muxcode-peercheck';
/** sockaddr_un.sun_path holds 104 bytes with the terminating NUL. */
export const MAX_SOCKET_PATH = 103;

export const NOT_INCLUDED_MESSAGE = "Computer control isn't included in this build.";
export const DEV_HELPER_MISSING_MESSAGE = 'Build the dev helper: `npm run helper:dev`';

export type HelperSelection =
  | { kind: 'app'; build: 'release' | 'dev'; bundleId: string; appPath: string; executablePath: string; peercheckPath: string; socketPath: string; install?: HelperInstallPlan }
  | { kind: 'fake'; script: string; socketPath: string; fakeEnv: Record<string, string>; install?: HelperInstallPlan }
  | { kind: 'missing'; reason: string };

export interface SelectHelperOptions {
  isPackaged: boolean;
  /** process.execPath: in a packaged build …/MuxCode.app/Contents/MacOS/MuxCode. */
  execPath: string;
  /** apps/desktop in a checkout (the dev helper's dist lives under it). */
  devRoot: string;
  /** paths.homeDir(): MUXCODE_HOME ?? the real home. The release helper is installed in <home>/Applications. */
  home: string;
  env: Record<string, string | undefined>;
  /** $(getconf DARWIN_USER_TEMP_DIR); read once when omitted. */
  userTempDir?: string;
  exists?: (p: string) => boolean;
}

let cachedTempDir: string | undefined;
/** The per-user temp dir, owned by the user and 0700 (…/T/). */
export function userTempDir(): string {
  cachedTempDir ??= execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } }).trim();
  return cachedTempDir;
}

export function helperSocketPath(tempDir: string, bundleId: string): string {
  return path.join(tempDir, bundleId, 'ctl.sock');
}

/** <home>/Applications: where setup installs the release helper. */
export function helperInstallDir(home: string): string {
  return path.join(home, 'Applications');
}

function appSelection(build: 'release' | 'dev', bundleId: string, appPath: string, peercheckPath: string, tempDir: string): Extract<HelperSelection, { kind: 'app' }> {
  return {
    kind: 'app', build, bundleId, appPath, peercheckPath,
    executablePath: path.join(appPath, 'Contents', 'MacOS', HELPER_EXECUTABLE),
    socketPath: helperSocketPath(tempDir, bundleId),
  };
}

const hasPayload = (dir: string, exists: (p: string) => boolean) =>
  exists(path.join(dir, PAYLOAD_ZIP)) && exists(path.join(dir, PAYLOAD_MANIFEST));

export function selectHelper(o: SelectHelperOptions): HelperSelection {
  const exists = o.exists ?? existsSync;
  if (o.isPackaged) {
    // …/MuxCode.app/Contents/MacOS/MuxCode -> …/MuxCode.app/Contents
    const contents = path.resolve(o.execPath, '..', '..');
    const payloadDir = path.join(contents, 'Resources', PAYLOAD_DIR);
    const peercheckPath = path.join(contents, 'Helpers', PEERCHECK_NAME);
    if (!hasPayload(payloadDir, exists) || !exists(peercheckPath)) return { kind: 'missing', reason: NOT_INCLUDED_MESSAGE };
    const installDir = helperInstallDir(o.home);
    return {
      ...appSelection('release', HELPER_BUNDLE_ID, path.join(installDir, HELPER_APP_NAME), peercheckPath, o.userTempDir ?? userTempDir()),
      install: { payloadDir, installDir, signing: 'codesign' },
    };
  }

  const forced = o.env.MUXCODE_COMPUTER_HELPER?.trim();
  if (forced?.startsWith('fake:')) {
    const script = path.resolve(o.devRoot, forced.slice('fake:'.length));
    const socketPath = o.env.MUXCODE_COMPUTER_SOCKET?.trim() || path.join(os.tmpdir(), `mcc-${process.pid}.sock`);
    const fakeEnv: Record<string, string> = {};
    for (const key of ['FAKE_HELPER_WORLD', 'FAKE_HELPER_LOG']) {
      const value = o.env[key];
      if (value) fakeEnv[key] = value;
    }
    // The install step for the fake: only into an isolated home (MUXCODE_HOME), never the owner's ~/Applications.
    const payloadDir = o.env.MUXCODE_COMPUTER_PAYLOAD?.trim();
    const isolatedHome = o.env.MUXCODE_HOME?.trim();
    const install: HelperInstallPlan | undefined = payloadDir && isolatedHome
      ? { payloadDir: path.resolve(payloadDir), installDir: helperInstallDir(isolatedHome), signing: 'fake' }
      : undefined;
    return { kind: 'fake', script, socketPath, fakeEnv, ...(install ? { install } : {}) };
  }

  const dist = path.join(o.devRoot, 'native', 'computer-helper', 'dist', 'dev');
  const appPath = path.join(dist, HELPER_DEV_APP_NAME);
  const peercheckPath = path.join(dist, PEERCHECK_NAME);
  if (!exists(appPath) || !exists(peercheckPath)) return { kind: 'missing', reason: DEV_HELPER_MISSING_MESSAGE };
  return appSelection('dev', HELPER_DEV_BUNDLE_ID, appPath, peercheckPath, o.userTempDir ?? userTempDir());
}
