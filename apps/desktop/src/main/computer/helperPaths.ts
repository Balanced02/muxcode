// Which computer helper main talks to, and where (docs/ARCHITECTURE.md §5.21). Pure but for two reads (a file-exists check and
// `getconf`), both injectable.
//
// Packaged: the helper inside this MuxCode.app, `Contents/Helpers/MuxCode Computer Helper.app`, and `Contents/Helpers/muxcode-peercheck`
// beside it; nothing in the environment can change that. Unpackaged, in this order:
//   1. MUXCODE_COMPUTER_HELPER=fake:<path>: the fake helper (tests/fixtures/fake-computer-helper.mjs), which main SPAWNS (it needs no
//      TCC) on MUXCODE_COMPUTER_SOCKET, with FAKE_HELPER_WORLD and FAKE_HELPER_LOG passed through. Like MUXCODE_KEYCHAIN_FILE, a packaged
//      build ignores all three.
//   2. the dev helper, if `npm run helper:dev` built one: native/computer-helper/dist/dev/MuxCode Computer Helper (Dev).app;
//   3. otherwise nothing, with the sentence that says how to build it.
// The socket is $(getconf DARWIN_USER_TEMP_DIR)<bundle id>/ctl.sock — the helper binds that same path from its own bundle id.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  | { kind: 'app'; build: 'release' | 'dev'; bundleId: string; appPath: string; executablePath: string; peercheckPath: string; socketPath: string }
  | { kind: 'fake'; script: string; socketPath: string; fakeEnv: Record<string, string> }
  | { kind: 'missing'; reason: string };

export interface SelectHelperOptions {
  isPackaged: boolean;
  /** process.execPath: in a packaged build …/MuxCode.app/Contents/MacOS/MuxCode. */
  execPath: string;
  /** apps/desktop in a checkout (the dev helper's dist lives under it). */
  devRoot: string;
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

function appSelection(build: 'release' | 'dev', bundleId: string, appPath: string, peercheckPath: string, tempDir: string): HelperSelection {
  return {
    kind: 'app', build, bundleId, appPath, peercheckPath,
    executablePath: path.join(appPath, 'Contents', 'MacOS', HELPER_EXECUTABLE),
    socketPath: helperSocketPath(tempDir, bundleId),
  };
}

export function selectHelper(o: SelectHelperOptions): HelperSelection {
  const exists = o.exists ?? existsSync;
  if (o.isPackaged) {
    // …/MuxCode.app/Contents/MacOS/MuxCode -> …/MuxCode.app/Contents/Helpers
    const helpers = path.resolve(o.execPath, '..', '..', 'Helpers');
    const appPath = path.join(helpers, HELPER_APP_NAME);
    const peercheckPath = path.join(helpers, PEERCHECK_NAME);
    if (!exists(appPath) || !exists(peercheckPath)) return { kind: 'missing', reason: NOT_INCLUDED_MESSAGE };
    return appSelection('release', HELPER_BUNDLE_ID, appPath, peercheckPath, o.userTempDir ?? userTempDir());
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
    return { kind: 'fake', script, socketPath, fakeEnv };
  }

  const dist = path.join(o.devRoot, 'native', 'computer-helper', 'dist', 'dev');
  const appPath = path.join(dist, HELPER_DEV_APP_NAME);
  const peercheckPath = path.join(dist, PEERCHECK_NAME);
  if (!exists(appPath) || !exists(peercheckPath)) return { kind: 'missing', reason: DEV_HELPER_MISSING_MESSAGE };
  return appSelection('dev', HELPER_DEV_BUNDLE_ID, appPath, peercheckPath, o.userTempDir ?? userTempDir());
}
