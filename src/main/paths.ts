// App directories (docs/ARCHITECTURE.md §5.1). Honours MUXCODE_HOME and MUXCODE_USER_DATA so tests never touch
// the real home or ~/Library/Application Support/MuxCode (ARCHITECTURE §0 rule 8).

import { mkdirSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function nonEmptyEnv(name: string): string | undefined {
  const v = process.env[name];
  return v !== undefined && v !== '' ? v : undefined;
}

/** MUXCODE_HOME ?? os.homedir() */
export function homeDir(): string {
  return nonEmptyEnv('MUXCODE_HOME') ?? os.homedir();
}

/** MUXCODE_USER_DATA ?? app.getPath('userData'). Call app.setName('MuxCode') before the first call. */
export function userDataDir(): string {
  const override = nonEmptyEnv('MUXCODE_USER_DATA');
  if (override) return override;
  // Lazy require: unit tests set MUXCODE_USER_DATA and never load electron.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const electron = require('electron') as typeof import('electron');
  if (!electron?.app?.getPath) {
    throw new Error('userDataDir(): not running inside Electron and MUXCODE_USER_DATA is not set');
  }
  return electron.app.getPath('userData');
}

/** <userData>/probe (mkdir -p). Fixed cwd for initialize/get_usage probes (TF 4.7). */
export function probeDir(): string {
  const dir = path.join(userDataDir(), 'probe');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** <userData>/login (0700). Per-attempt BROWSER helper scripts + url files (TF 1.8). */
export function loginDir(): string {
  const dir = path.join(userDataDir(), 'login');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700); // mkdir's mode is masked by umask and ignored for existing dirs
  return dir;
}

/** process.env.USER ?? os.userInfo().username (the keychain account attribute, TF 1.3). */
export function osUser(): string {
  return nonEmptyEnv('USER') ?? os.userInfo().username;
}
