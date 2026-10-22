// Grok homes and session paths (docs/ARCHITECTURE.md §5.3b, TF 10.2, TF 10.4). Stat-only: nothing here opens a file inside a Grok
// home. The credential is a file there (`auth.json`, TF 10.3), so MuxCode only ever asks whether it exists.
//
// A session lives at `<GROK_HOME|~/.grok>/sessions/<encodeURIComponent(cwd)>/<sessionId>/`, the cwd encoded exactly as given to
// session/new (no realpath, TF 10.4). An encoded name over 255 bytes becomes "a slug plus a hash" with the cwd in a `.cwd` file; that
// form is documented, not observed, and its hash is unknown, so grokUpdatesPath does not guess it: locateGrokSessionDir finds any session
// dir by its id (ids are unique per home). It also covers a cwd whose encoding by Grok differs from JavaScript's encodeURIComponent for
// characters such as `!'()*`, which no capture has checked.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { isGrokSessionId } from './ids';

export { GROK_TRANSCRIPT_RE, isGrokTranscriptPath } from '@shared/grok/paths';

/** The default home's name under HOME: `configDir: null` means GROK_HOME unset, i.e. `<home>/.grok` (§0 rule 2). */
export const GROK_DEFAULT_HOME_NAME = '.grok';
/** NAME_MAX: past this many bytes the encoded cwd is replaced by a slug plus a hash (TF 10.4). */
export const GROK_MAX_CWD_DIR_BYTES = 255;
export const GROK_SESSIONS_DIR = 'sessions';
export const GROK_UPDATES_FILE = 'updates.jsonl';
export const GROK_SUMMARY_FILE = 'summary.json';
/** The credential (TF 10.3): stat'ed or accessed only, never opened, read, copied or logged (§0 rule 1). */
export const GROK_AUTH_FILE = 'auth.json';

/** The Grok home an account's `configDir` names: the exact string, or `<home>/.grok` for null. */
export function grokHomeDir(configDir: string | null, home: string): string {
  return configDir ?? path.join(home, GROK_DEFAULT_HOME_NAME);
}

export function grokSessionsDir(grokHome: string): string {
  return path.join(grokHome, GROK_SESSIONS_DIR);
}

/**
 * The cwd's folder name under `sessions/`: `encodeURIComponent(cwd)` of the exact string, or undefined when that is over 255 bytes (the
 * slug-plus-hash form, not predictable) or the string cannot be encoded (a lone surrogate).
 */
export function grokCwdDirName(cwd: string): string | undefined {
  let name: string;
  try {
    name = encodeURIComponent(cwd);
  } catch {
    return undefined;
  }
  // encodeURIComponent's output is ASCII, so its length is its byte count.
  return name.length > 0 && name.length <= GROK_MAX_CWD_DIR_BYTES ? name : undefined;
}

/** `<grokHome>/sessions/<encodeURIComponent(cwd)>/<sessionId>`, or undefined when the cwd's name is not predictable or the id not a UUID. */
export function grokSessionDir(grokHome: string, cwd: string, sessionId: string): string | undefined {
  const name = grokCwdDirName(cwd);
  if (!name || !isGrokSessionId(sessionId)) return undefined;
  return path.join(grokSessionsDir(grokHome), name, sessionId);
}

/** The session's `updates.jsonl` (the persisted ACP stream, TF 10.4), or undefined as grokSessionDir. Lexical: nothing is stat'ed. */
export function grokUpdatesPath(grokHome: string, cwd: string, sessionId: string): string | undefined {
  const dir = grokSessionDir(grokHome, cwd, sessionId);
  return dir ? path.join(dir, GROK_UPDATES_FILE) : undefined;
}

async function isRealDir(p: string): Promise<boolean> {
  try {
    return (await fsp.lstat(p)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The session's folder in this home, else undefined. With `cwd`, its encoded folder is tried first; otherwise (or when it is not there)
 * every `sessions/<folder>/<sessionId>/` is looked for, folders in name order. readdir and lstat only; a symlink is never followed.
 */
export async function locateGrokSessionDir(grokHome: string, sessionId: string, cwd?: string): Promise<string | undefined> {
  if (!isGrokSessionId(sessionId)) return undefined;
  if (cwd !== undefined) {
    const direct = grokSessionDir(grokHome, cwd, sessionId);
    if (direct && (await isRealDir(direct))) return direct;
  }
  const root = grokSessionsDir(grokHome);
  let names: string[];
  try {
    names = (await fsp.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return undefined;
  }
  for (const name of names) {
    const dir = path.join(root, name, sessionId);
    if (await isRealDir(dir)) return dir;
  }
  return undefined;
}

/** The session's `updates.jsonl` where it is on disk (located as locateGrokSessionDir), else undefined. Not stat'ed itself. */
export async function locateGrokUpdatesPath(grokHome: string, sessionId: string, cwd?: string): Promise<string | undefined> {
  const dir = await locateGrokSessionDir(grokHome, sessionId, cwd);
  return dir ? path.join(dir, GROK_UPDATES_FILE) : undefined;
}

/**
 * True when this home holds the session: `sessions/<folder>/<sessionId>/summary.json` is a file (stat only). Resume and load run only
 * then, since an id the home does not have is looked up on xAI's server and can start a sign-in by itself (grok design D13, TF 10.3, TF 10.4).
 */
export async function grokSessionDirExists(grokHome: string, sessionId: string): Promise<boolean> {
  const dir = await locateGrokSessionDir(grokHome, sessionId);
  if (!dir) return false;
  try {
    return (await fsp.stat(path.join(dir, GROK_SUMMARY_FILE))).isFile();
  } catch {
    return false;
  }
}

/**
 * The cwd this home holds the session under when that is another spelling than `cwd`, else undefined: when its folder is `cwd`'s own,
 * when the home does not hold it, when `cwd` is past 255 encoded bytes (its folder is then the slug-plus-hash form, documented but not
 * observed, whose hash is unknown: TF 10.4 [D: 17-sessions.md]), or when the folder's name decodes to no absolute path. Grok keys a
 * session by the exact cwd string session/new got and resumes it only with that string (TF 10.4), so `/tmp/x` and `/private/tmp/x` are
 * two folders to it (TF 10.13). The name is decoded, so a character Grok may encode unlike encodeURIComponent (`!'()*`) still compares
 * equal. readdir and lstat only: no file is read.
 */
export async function grokSessionCwdElsewhere(grokHome: string, sessionId: string, cwd: string): Promise<string | undefined> {
  if (grokCwdDirName(cwd) === undefined) return undefined;
  const dir = await locateGrokSessionDir(grokHome, sessionId, cwd);
  if (!dir) return undefined;
  let recorded: string;
  try {
    recorded = decodeURIComponent(path.basename(path.dirname(dir)));
  } catch {
    return undefined;
  }
  return recorded.startsWith('/') && recorded !== cwd ? recorded : undefined;
}

/** Whether the home has a credential file (stat only; D13: never start or resume a Grok session in a signed-out home). */
export async function grokAuthFileExists(grokHome: string): Promise<boolean> {
  try {
    return (await fsp.stat(path.join(grokHome, GROK_AUTH_FILE))).isFile();
  } catch {
    return false;
  }
}
