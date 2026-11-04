// Codex session files MuxCode owns, and the home's names. MuxCode never opens `auth.json`, `config.toml`, `sessions/` or a `*.sqlite` in a
// Codex home: path building and lstat only, except the driver's own append of `updates.jsonl` and `summary.json`.
//
// `<userData>/codex-sessions/<home key>/<cwd segment>/<encodeURIComponent(threadId)>/updates.jsonl`
// In MuxCode's own data, as a Copilot session's is. The home key is 16 hex of sha256(the Codex home), so two accounts never share a folder.
// The cwd segment is `encodeURIComponent(cwd)` up to 200 bytes, else the sha256 of the cwd.

import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';

export { CODEX_TRANSCRIPT_RE, isCodexTranscriptPath } from '@shared/codex/paths';

/** The default home's name under HOME: `configDir: null` means CODEX_HOME unset, i.e. `<home>/.codex`. */
export const CODEX_DEFAULT_HOME_NAME = '.codex';
export const CODEX_CWD_SEGMENT_MAX = 200;
/** The folder under userData that holds every Codex session MuxCode recorded. */
export const CODEX_SESSIONS_DIR = 'codex-sessions';
export const CODEX_UPDATES_FILE = 'updates.jsonl';
export const CODEX_SUMMARY_FILE = 'summary.json';
/** The home's credential file (TF 13.3). Presence is asked with lstat only; it is never opened (§0 rule 1). */
export const CODEX_AUTH_FILE = 'auth.json';

/** The Codex home an account's `configDir` names: the exact string, or `<home>/.codex` for null. */
export function codexHomeDir(configDir: string | null, home: string): string {
  return configDir ?? path.join(home, CODEX_DEFAULT_HOME_NAME);
}

/** The cwd's folder name. A lone surrogate falls through to the hash. */
export function codexCwdSegment(cwd: string): string {
  let encoded = '';
  try {
    encoded = encodeURIComponent(cwd);
  } catch {
    encoded = '';
  }
  if (encoded.length > 0 && encoded.length <= CODEX_CWD_SEGMENT_MAX) return encoded;
  return createHash('sha256').update(cwd, 'utf8').digest('hex');
}

/** `<sessionsRoot>/<home key>`: every session of one Codex home. */
export function codexHomeSessionsDir(sessionsRoot: string, codexHome: string): string {
  return path.join(sessionsRoot, createHash('sha256').update(codexHome, 'utf8').digest('hex').slice(0, 16));
}

/** `<sessionsRoot>/<home key>/<cwd segment>/<encodeURIComponent(threadId)>`. */
export function codexSessionDir(sessionsRoot: string, codexHome: string, cwd: string, threadId: string): string {
  return path.join(codexHomeSessionsDir(sessionsRoot, codexHome), codexCwdSegment(cwd), encodeURIComponent(threadId));
}

/** The session's `updates.jsonl`. Lexical: nothing is stat'ed. */
export function codexUpdatesPath(sessionsRoot: string, codexHome: string, cwd: string, threadId: string): string {
  return path.join(codexSessionDir(sessionsRoot, codexHome, cwd, threadId), CODEX_UPDATES_FILE);
}

async function isRealDir(p: string): Promise<boolean> {
  try {
    return (await fsp.lstat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** The session's `updates.jsonl` under `sessionsRoot`, by its cwd, else by its id in any cwd folder; undefined when it is not there. */
export async function locateCodexUpdatesPath(sessionsRoot: string, codexHome: string, threadId: string, cwd?: string): Promise<string | undefined> {
  if (typeof threadId !== 'string' || threadId === '') return undefined;
  const root = codexHomeSessionsDir(sessionsRoot, codexHome);
  const leaf = encodeURIComponent(threadId);
  if (cwd !== undefined) {
    const direct = path.join(root, codexCwdSegment(cwd), leaf);
    if (await isRealDir(direct)) return path.join(direct, CODEX_UPDATES_FILE);
  }
  if (!(await isRealDir(root))) return undefined;
  const names = await fsp.readdir(root, { withFileTypes: true }).then((l) => l.filter((d) => d.isDirectory()).map((d) => d.name).sort(), () => [] as string[]);
  for (const name of names) if (await isRealDir(path.join(root, name, leaf))) return path.join(root, name, leaf, CODEX_UPDATES_FILE);
  return undefined;
}

/**
 * Whether `auth.json` is present in the home. lstat only: ENOENT is absent, anything else counts as present, so a folder MuxCode cannot
 * prove empty is not deleted. The file is never opened.
 */
export async function codexAuthFileHeld(codexHome: string): Promise<boolean> {
  try {
    await fsp.lstat(path.join(codexHome, CODEX_AUTH_FILE));
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}
