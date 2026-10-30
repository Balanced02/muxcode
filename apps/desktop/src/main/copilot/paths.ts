// Copilot session files MuxCode owns. The CLI does not persist an ACP stream MuxCode can read, and MuxCode never opens
// `config.json`, `session-state/` or `session-store.db`. Stat and path building only, except the driver's own append of
// `updates.jsonl` and an optional `summary.json` it wrote itself.
//
// `<userData>/copilot-sessions/<home key>/<cwd segment>/<encodeURIComponent(sessionId)>/updates.jsonl`
// In MuxCode's own data, never in the Copilot home: MuxCode writes into no provider home it did not create (CLAUDE.md hard rules), and
// the default ~/.copilot is the owner's. The home key is the first 16 hex of sha256(Copilot home), so two accounts never share a folder.
// The cwd segment is `encodeURIComponent(cwd)` when that is at most 200 bytes, else the sha256 of the cwd. `copilot-sessions` does not
// contain the substring `/sessions/`, so a Copilot path never matches GROK_TRANSCRIPT_RE. The session id is whatever the server
// returned; it is not required to be a UUID.
//
// Legacy: the first Copilot build wrote `<COPILOT_HOME|~/.copilot>/muxcode-sessions/<cwd segment>/<id>/updates.jsonl`. Such a path
// still reads; a resume copies it into the new place once (the driver), and nothing new is written under a Copilot home.

import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';

export { COPILOT_TRANSCRIPT_RE, isCopilotTranscriptPath } from '@shared/copilot/paths';

/** The default home's name under HOME: `configDir: null` means COPILOT_HOME unset, i.e. `<home>/.copilot`. */
export const COPILOT_DEFAULT_HOME_NAME = '.copilot';
/** Past this many bytes the encoded cwd is replaced by its sha256. encodeURIComponent's output is ASCII. */
export const COPILOT_CWD_SEGMENT_MAX = 200;
/** The folder under userData that holds every Copilot session MuxCode recorded. */
export const COPILOT_SESSIONS_DIR = 'copilot-sessions';
/** The first build's folder inside the Copilot home. Read and copied from, never written. */
export const COPILOT_LEGACY_SESSIONS_DIR = 'muxcode-sessions';
export const COPILOT_UPDATES_FILE = 'updates.jsonl';
export const COPILOT_SUMMARY_FILE = 'summary.json';
/**
 * The CLI's own config. Presence is asked with lstat only, and only to decide whether a failed sign-in's new folder already holds
 * a credential (so it is not deleted). The file is never opened.
 */
export const COPILOT_CONFIG_FILE = 'config.json';

/** The Copilot home an account's `configDir` names: the exact string, or `<home>/.copilot` for null. */
export function copilotHomeDir(configDir: string | null, home: string): string {
  return configDir ?? path.join(home, COPILOT_DEFAULT_HOME_NAME);
}

/** The cwd's folder name under `muxcode-sessions/`. A lone surrogate falls through to the hash. */
export function copilotCwdSegment(cwd: string): string {
  let encoded = '';
  try {
    encoded = encodeURIComponent(cwd);
  } catch {
    encoded = '';
  }
  if (encoded.length > 0 && encoded.length <= COPILOT_CWD_SEGMENT_MAX) return encoded;
  return createHash('sha256').update(cwd, 'utf8').digest('hex');
}

/** One Copilot home's folder name under `copilot-sessions/`: 16 hex of sha256(home), the exact string. */
export function copilotHomeKey16(copilotHome: string): string {
  return createHash('sha256').update(copilotHome, 'utf8').digest('hex').slice(0, 16);
}

/** `<sessionsRoot>/<home key>`: every session of one Copilot home. */
export function copilotHomeSessionsDir(sessionsRoot: string, copilotHome: string): string {
  return path.join(sessionsRoot, copilotHomeKey16(copilotHome));
}

/** `<sessionsRoot>/<home key>/<cwd segment>/<encodeURIComponent(sessionId)>`. */
export function copilotSessionDir(sessionsRoot: string, copilotHome: string, cwd: string, sessionId: string): string {
  return path.join(copilotHomeSessionsDir(sessionsRoot, copilotHome), copilotCwdSegment(cwd), encodeURIComponent(sessionId));
}

/** The session's `updates.jsonl`. Lexical: nothing is stat'ed. */
export function copilotUpdatesPath(sessionsRoot: string, copilotHome: string, cwd: string, sessionId: string): string {
  return path.join(copilotSessionDir(sessionsRoot, copilotHome, cwd, sessionId), COPILOT_UPDATES_FILE);
}

/** Where the first build kept the session: `<home>/muxcode-sessions/<cwd segment>/<id>`. Never written. */
export function copilotLegacySessionDir(copilotHome: string, cwd: string, sessionId: string): string {
  return path.join(copilotHome, COPILOT_LEGACY_SESSIONS_DIR, copilotCwdSegment(cwd), encodeURIComponent(sessionId));
}

async function isRealDir(p: string): Promise<boolean> {
  try {
    return (await fsp.lstat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** The session's folder under `root` (`<root>/<cwd folder>/<encoded id>`): the encoded cwd first, else every cwd folder. */
async function findSessionDir(root: string, sessionId: string, cwd?: string): Promise<string | undefined> {
  if (cwd !== undefined) {
    const direct = path.join(root, copilotCwdSegment(cwd), encodeURIComponent(sessionId));
    if (await isRealDir(direct)) return direct;
  }
  if (!(await isRealDir(root))) return undefined;
  let names: string[];
  try {
    names = (await fsp.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return undefined;
  }
  const leaf = encodeURIComponent(sessionId);
  for (const name of names) {
    const dir = path.join(root, name, leaf);
    if (await isRealDir(dir)) return dir;
  }
  return undefined;
}

/**
 * The session's folder, else undefined: under `sessionsRoot` first, then the first build's `muxcode-sessions/` in the Copilot home.
 * readdir and lstat only; a symlink is never followed.
 */
export async function locateCopilotSessionDir(
  o: { sessionsRoot?: string; copilotHome: string }, sessionId: string, cwd?: string,
): Promise<string | undefined> {
  if (typeof sessionId !== 'string' || sessionId === '') return undefined;
  const own = o.sessionsRoot ? await findSessionDir(copilotHomeSessionsDir(o.sessionsRoot, o.copilotHome), sessionId, cwd) : undefined;
  return own ?? findSessionDir(path.join(o.copilotHome, COPILOT_LEGACY_SESSIONS_DIR), sessionId, cwd);
}

/** The session's `updates.jsonl` where it is on disk, else undefined. Not stat'ed itself. */
export async function locateCopilotUpdatesPath(
  o: { sessionsRoot?: string; copilotHome: string }, sessionId: string, cwd?: string,
): Promise<string | undefined> {
  const dir = await locateCopilotSessionDir(o, sessionId, cwd);
  return dir ? path.join(dir, COPILOT_UPDATES_FILE) : undefined;
}

/**
 * Whether `config.json` is present in the home. lstat only: ENOENT is absent, anything else (including a symlink, a directory,
 * or a permission error) counts as present so a folder MuxCode cannot prove empty is not deleted. The file is never opened.
 */
export async function copilotConfigFileHeld(copilotHome: string): Promise<boolean> {
  try {
    await fsp.lstat(path.join(copilotHome, COPILOT_CONFIG_FILE));
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}
