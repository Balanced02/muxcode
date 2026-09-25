// git through execFile (docs/ARCHITECTURE.md §5.11). No shell; cwd per call; env = buildChildEnv(base, {configDir: null}) minus
// GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE / … (§5.11 list) plus GIT_OPTIONAL_LOCKS=0 and GIT_TERMINAL_PROMPT=0; renderer-supplied
// paths go after `--`. Serves MuxApi `git.status/diff/commit/branches/watch/unwatch` and is used by
// SessionManager (worktrees, summaries), FileService (ls-files), RecentRepos and projects.clone. Never pushes, never fetches.

import { execFile, type ExecFileException } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { watch as fsWatch, promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  GitBranches, GitCommitOptions, GitCommitResult, GitDiff, GitFileChange, GitFileStatus, GitInstallInfo, GitStatus, WorktreeInfo,
} from '@shared/models';
import { buildChildEnv } from '../env/childEnv';

/** Runs `git <args>` in cwd. Resolves with the exit code (never rejects on a non-zero exit; rejects only when git cannot start). */
export type GitExec = (args: string[], o: { cwd: string; input?: string; env: Record<string, string>; maxBuffer?: number; timeoutMs?: number })
  => Promise<{ code: number; stdout: string; stderr: string }>;

export interface GitServiceOptions {
  baseEnv: () => Record<string, string | undefined>;
  gitBinary?: string;              // default 'git' (resolved on the sanitized PATH)
  exec?: GitExec;                  // injectable for tests; default execFile(gitBinary)
  watchDebounceMs?: number;        // default 500
  maxPatchBytes?: number;          // default 400_000 (GitDiff.truncated beyond)
  watch?: (dir: string, onChange: (relPath: string) => void) => () => void;   // injectable fs.watch (recursive); returns close
}

/** Variables that make git operate on a different repository than the cwd's (set inside git hooks). §5.11 */
const REPO_SELECTING_ENV = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR', 'GIT_PREFIX', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES',
] as const;

const DEFAULT_TIMEOUT_MS = 30_000;
const COMMIT_TIMEOUT_MS = 5 * 60_000;       // hooks may run linters/tests
const WORKTREE_TIMEOUT_MS = 5 * 60_000;     // checkout + post-checkout hooks
const CLONE_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_MAX_BUFFER = 32 * 1024 * 1024;
const LIST_MAX_BUFFER = 256 * 1024 * 1024;
/** ignoredFiles(): entries listed by default (the confirmation shows them; the count says when there are more). */
export const IGNORED_LIST_MAX = 200;
/** Untracked files count their lines as additions (§5.11); bounded so a huge untracked tree cannot stall status. */
const UNTRACKED_COUNT_MAX_FILES = 2_000;
const UNTRACKED_COUNT_MAX_BYTES = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8_000;           // git's buffer_is_binary window
/** Watch paths (relative to the repo root) that change without affecting status, or that our own status calls touch. */
const WATCH_IGNORED_PREFIXES = ['.git/objects', '.git/logs', '.git/fsmonitor--daemon'];

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];

function defaultExec(bin: string): GitExec {
  return (args, o) => new Promise((resolve, reject) => {
    const child = execFile(bin, args, {
      cwd: o.cwd, env: o.env, encoding: 'utf8', windowsHide: true,
      maxBuffer: o.maxBuffer ?? DEFAULT_MAX_BUFFER, timeout: o.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    }, (err: ExecFileException | null, stdout: string, stderr: string) => {
      if (!err) return resolve({ code: 0, stdout, stderr });
      if (typeof err.code === 'number') return resolve({ code: err.code, stdout, stderr });
      if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return resolve({ code: -1, stdout, stderr: stderr || 'git output exceeded the buffer limit' });
      }
      if (err.killed || err.signal) {
        const why = err.killed ? `timed out after ${Math.round((o.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)} s` : `terminated (${err.signal})`;
        return resolve({ code: -1, stdout, stderr: `${stderr}${stderr && !stderr.endsWith('\n') ? '\n' : ''}git ${args.find((a) => !a.startsWith('-')) ?? ''} ${why}` });
      }
      reject(err);   // git could not start (ENOENT binary or cwd, EACCES)
    });
    child.stdin?.on('error', () => { /* EPIPE when git exits without reading stdin */ });
    child.stdin?.end(o.input);
  });
}

function defaultWatch(dir: string, onChange: (relPath: string) => void): () => void {
  try {
    const w = fsWatch(dir, { recursive: true, persistent: false }, (_event, filename) => onChange(filename ? String(filename) : ''));
    w.on('error', () => { try { w.close(); } catch { /* already closed */ } });
    return () => { try { w.close(); } catch { /* already closed */ } };
  } catch {
    return () => {};
  }
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const outputError = (r: { code: number; stdout: string; stderr: string }, what: string): string =>
  r.stderr.trim() || r.stdout.trim() || `${what} failed (exit ${r.code})`;

/**
 * A renderer-supplied repo-root-relative path: not empty, not absolute, no `..` segment, no NUL (§4 path conventions).
 * Returns the normalised posix form.
 */
function repoRelative(p: string): string {
  if (typeof p !== 'string' || p === '' || p.includes('\0')) throw new Error('Invalid path');
  if (path.posix.isAbsolute(p)) throw new Error(`Path must be relative to the repository: ${p}`);
  const norm = path.posix.normalize(p);
  if (norm === '.' || p.split('/').includes('..')) {
    throw new Error(`Path must stay inside the repository: ${p}`);
  }
  return norm.replace(/^\.\//, '');
}

/** Branch names, bases and URLs from the renderer must not be parsed as options (§5.11). */
function assertNotOption(value: string, what: string): void {
  if (typeof value !== 'string' || value.trim() === '' || value.startsWith('-') || /[\0\n\r]/.test(value)) {
    throw new Error(`Invalid ${what}: ${JSON.stringify(value)}`);
  }
}

async function exists(p: string): Promise<boolean> {
  try { await fsp.lstat(p); return true; } catch { return false; }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

// ---- parsers ----

interface StatusEntry { kind: '1' | '2' | 'u' | '?'; xy: string; path: string; oldPath?: string }
interface ParsedStatus { oid?: string; branch?: string; upstream?: string; ahead: number; behind: number; entries: StatusEntry[] }

/** Splits `s` on the first `n - 1` spaces (the last field is a path that may contain spaces). */
function splitFields(s: string, n: number): string[] {
  const out: string[] = [];
  let start = 0;
  for (let k = 0; k < n - 1; k++) {
    const sp = s.indexOf(' ', start);
    if (sp < 0) break;
    out.push(s.slice(start, sp));
    start = sp + 1;
  }
  out.push(s.slice(start));
  return out;
}

/** `status --porcelain=v2 --branch -z`: headers and entries are NUL-terminated; a rename's origin path is the next token. */
function parseStatusV2(out: string): ParsedStatus {
  const res: ParsedStatus = { ahead: 0, behind: 0, entries: [] };
  const tokens = out.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!t) continue;
    if (t.startsWith('# ')) {
      const [key, ...rest] = t.slice(2).split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') res.oid = value === '(initial)' ? undefined : value;
      else if (key === 'branch.head') res.branch = value === '(detached)' ? undefined : value;
      else if (key === 'branch.upstream') res.upstream = value;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) { res.ahead = Number(m[1]); res.behind = Number(m[2]); }
      }
    } else if (t.startsWith('1 ')) {
      const f = splitFields(t, 9);
      res.entries.push({ kind: '1', xy: f[1], path: f[8] });
    } else if (t.startsWith('2 ')) {
      const f = splitFields(t, 10);
      res.entries.push({ kind: '2', xy: f[1], path: f[9], oldPath: tokens[++i] });
    } else if (t.startsWith('u ')) {
      const f = splitFields(t, 11);
      res.entries.push({ kind: 'u', xy: f[1], path: f[10] });
    } else if (t.startsWith('? ')) {
      res.entries.push({ kind: '?', xy: '??', path: t.slice(2) });
    }
  }
  return res;
}

/** One entry per path: a tracked entry wins over an untracked one for the same path (`git rm --cached` leaves both). */
function mergeEntries(entries: StatusEntry[]): StatusEntry[] {
  const byPath = new Map<string, StatusEntry>();
  for (const e of entries) {
    const prev = byPath.get(e.path);
    if (!prev || prev.kind === '?') byPath.set(e.path, e);
  }
  return [...byPath.values()];
}

/** Status letter against HEAD (the Changes panel shows working tree vs HEAD). */
function statusLetter(e: StatusEntry): GitFileStatus {
  if (e.kind === '?') return '?';
  if (e.kind === 'u') return 'U';
  const [x, y] = e.xy;
  if (e.kind === '2') return x === 'C' ? 'C' : 'R';
  if (x === 'A' || y === 'A') return 'A';
  if (x === 'D' || y === 'D') return 'D';
  return 'M';
}

/** The worktree differs from the index for this entry, so a commit has to `add` it first. */
const needsAdd = (e: StatusEntry): boolean => e.kind === '?' || e.kind === 'u' || e.xy[1] !== '.';

interface IndexBackup { file: string; bytes: Buffer | null }

/**
 * Puts an index backup back the way git writes the index: into `index.lock` (created exclusively, so a git that holds the index is never
 * overwritten) and renamed over the index. Retries briefly while another git holds the lock; false when it could not.
 */
async function restoreIndexFile(b: IndexBackup): Promise<boolean> {
  const lock = `${b.file}.lock`;
  for (let attempt = 0; attempt < 20; attempt++) {
    let handle: fsp.FileHandle;
    try {
      handle = await fsp.open(lock, 'wx');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return false;
      await new Promise((r) => setTimeout(r, 50));
      continue;
    }
    try {
      if (b.bytes) await handle.writeFile(b.bytes);
      await handle.close();
      if (b.bytes) await fsp.rename(lock, b.file);
      else {
        await fsp.rm(b.file, { force: true });
        await fsp.rm(lock, { force: true });
      }
      return true;
    } catch {
      await handle.close().catch(() => undefined);
      await fsp.rm(lock, { force: true }).catch(() => undefined);
      return false;
    }
  }
  return false;
}

/** A successful commit reports at most this many git warnings. */
const MAX_COMMIT_WARNINGS = 6;

/**
 * Git's warnings worth showing after a commit: its `warning:` lines (not the hints under them), and a note when git made up the identity
 * ("Your name and email address were configured automatically", with the committer it used).
 */
function gitWarnings(...outputs: string[]): string[] {
  const out: string[] = [];
  for (const text of outputs) {
    for (const line of text.split('\n')) {
      const m = /^warning:\s*(.+?)\s*$/.exec(line);
      if (m && !out.includes(m[1]!)) out.push(m[1]!);
    }
    if (/configured automatically/i.test(text)) {
      const who = /Committer:\s*(.+)/.exec(text)?.[1]?.trim();
      out.push(`Git chose the author name and email by itself${who ? ` (${who})` : ''}. Set user.name and user.email to pick them.`);
    }
  }
  return out;
}

interface LineCounts { additions: number; deletions: number; binary: boolean }

/** `diff --numstat -z`: `a\td\tpath\0`, renames `a\td\t\0old\0new\0`, binaries `-\t-\t…`. Keyed by the (new) path. */
function parseNumstat(out: string): Map<string, LineCounts> {
  const map = new Map<string, LineCounts>();
  const tokens = out.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(tokens[i]);
    if (!m) continue;
    let p = m[3];
    if (p === '') { i += 2; p = tokens[i] ?? ''; }
    const binary = m[1] === '-' || m[2] === '-';
    map.set(p, { additions: binary ? 0 : Number(m[1]), deletions: binary ? 0 : Number(m[2]), binary });
  }
  return map;
}

/** Line count of an untracked file as git would count it for a new-file diff; regular files only (symlinks count one line). */
async function countUntracked(abs: string): Promise<LineCounts> {
  const zero = { additions: 0, deletions: 0, binary: false };
  let st;
  try { st = await fsp.lstat(abs); } catch { return zero; }
  if (st.isSymbolicLink()) return { additions: 1, deletions: 0, binary: false };
  if (!st.isFile() || st.size === 0) return zero;
  let fh;
  try {
    fh = await fsp.open(abs, 'r');
    const buf = Buffer.allocUnsafe(64 * 1024);
    let pos = 0; let newlines = 0; let last = -1;
    while (pos < UNTRACKED_COUNT_MAX_BYTES) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, UNTRACKED_COUNT_MAX_BYTES - pos), pos);
      if (bytesRead === 0) break;
      const chunk = buf.subarray(0, bytesRead);
      if (pos < BINARY_SNIFF_BYTES && chunk.subarray(0, BINARY_SNIFF_BYTES - pos).includes(0)) return { additions: 0, deletions: 0, binary: true };
      for (let i = 0; i < bytesRead; i++) if (chunk[i] === 10) newlines++;
      last = chunk[bytesRead - 1];
      pos += bytesRead;
    }
    return { additions: newlines + (last !== -1 && last !== 10 ? 1 : 0), deletions: 0, binary: false };
  } catch {
    return zero;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** Cuts at the last line break within maxBytes; a first line longer than that is cut at a UTF-8 character boundary. */
function truncatePatch(patch: string, maxBytes: number): { patch: string; truncated: boolean } {
  const buf = Buffer.from(patch, 'utf8');
  if (buf.length <= maxBytes) return { patch, truncated: false };
  const nl = maxBytes > 0 ? buf.lastIndexOf(10, maxBytes - 1) : -1;
  let end = nl >= 0 ? nl + 1 : Math.max(0, maxBytes);
  if (nl < 0) while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;   // never split a multi-byte character
  return { patch: buf.subarray(0, end).toString('utf8'), truncated: true };
}

const isBinaryPatch = (patch: string): boolean => /^Binary files .* differ$/m.test(patch) || /^GIT binary patch$/m.test(patch);

/** `git clone` target name: last path segment of the URL without `.git` (`git@host:acme/harbor.git` -> harbor). */
function repoNameFromUrl(url: string): string | null {
  const trimmed = url.trim().replace(/[/\\]+$/, '').replace(/\.git$/i, '').replace(/[/\\]+$/, '');
  const name = trimmed.split(/[/\\:]/).pop() ?? '';
  return name && name !== '.' && name !== '..' ? name : null;
}

function worktreesFromPorcelain(records: string[][]): { path: string; branch?: string; head?: string }[] {
  const out: { path: string; branch?: string; head?: string }[] = [];
  for (const rec of records) {
    const wt: { path: string; branch?: string; head?: string } = { path: '' };
    for (const line of rec) {
      if (line.startsWith('worktree ')) wt.path = line.slice('worktree '.length);
      else if (line.startsWith('HEAD ')) wt.head = line.slice('HEAD '.length);
      else if (line.startsWith('branch ')) wt.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    }
    if (wt.path) out.push(wt);
  }
  return out;
}

interface WatchEntry { refs: number; closers: (() => void)[]; timer?: ReturnType<typeof setTimeout>; firstAt?: number; closed: boolean }

export class GitService extends EventEmitter {   // emits 'changed' (cwd: string) -> MuxEvent git.changed
  private readonly baseEnv: () => Record<string, string | undefined>;
  private readonly exec: GitExec;
  private readonly debounceMs: number;
  private readonly maxPatchBytes: number;
  private readonly watchFn: (dir: string, onChange: (relPath: string) => void) => () => void;
  private infoPromise?: Promise<GitInstallInfo>;
  private readonly watchers = new Map<string, WatchEntry>();
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(o: GitServiceOptions) {
    super();
    this.baseEnv = o.baseEnv;
    this.exec = o.exec ?? defaultExec(o.gitBinary ?? 'git');
    this.debounceMs = o.watchDebounceMs ?? 500;
    this.maxPatchBytes = o.maxPatchBytes ?? 400_000;
    this.watchFn = o.watch ?? defaultWatch;
  }

  /** Child env for every git call (§5.11). Built per call so a refreshed login-shell env applies. */
  private env(): Record<string, string> {
    const env = { ...buildChildEnv(this.baseEnv(), { configDir: null }) };
    for (const key of REPO_SELECTING_ENV) delete env[key];
    // git is not a claude process: hooks that launch `claude` must not inherit the SDK markers (as for the shell terminal, §5.9).
    delete env.CLAUDE_CODE_ENTRYPOINT;
    delete env.CLAUDE_AGENT_SDK_CLIENT_APP;
    env.GIT_OPTIONAL_LOCKS = '0';
    env.GIT_TERMINAL_PROMPT = '0';
    return env;
  }

  private run(cwd: string, args: string[], extra?: { input?: string; maxBuffer?: number; timeoutMs?: number }) {
    return this.exec(args, { cwd, env: this.env(), ...extra });
  }

  /** `git --version` + `config --global user.name/user.email`. installed:false when git cannot run. Cached after the first call. */
  info(): Promise<GitInstallInfo> {
    this.infoPromise ??= (async (): Promise<GitInstallInfo> => {
      const cwd = os.tmpdir();
      try {
        const v = await this.run(cwd, ['--version']);
        if (v.code !== 0) return { installed: false };
        const version = /git version (\S+)/.exec(v.stdout)?.[1];
        const read = async (key: string) => {
          const r = await this.run(cwd, ['config', '--global', '--get', key]);
          const value = r.code === 0 ? r.stdout.trim() : '';
          return value || undefined;
        };
        const [userName, userEmail] = await Promise.all([read('user.name'), read('user.email')]);
        const info: GitInstallInfo = { installed: true };
        if (version) info.version = version;
        if (userName) info.userName = userName;
        if (userEmail) info.userEmail = userEmail;
        return info;
      } catch {
        return { installed: false };
      }
    })();
    return this.infoPromise;
  }

  /** `rev-parse --show-toplevel`; null outside a repo (or when git cannot run). */
  async repoRoot(cwd: string): Promise<string | null> {
    try {
      const r = await this.run(cwd, ['rev-parse', '--show-toplevel']);
      const top = r.stdout.replace(/\r?\n$/, '');
      return r.code === 0 && top ? top : null;
    } catch {
      return null;
    }
  }

  /** The empty tree's id in this repo's object format (diff base for a repo without commits). */
  private async emptyTree(root: string): Promise<string> {
    const r = await this.run(root, ['hash-object', '-t', 'tree', '/dev/null']);
    const id = r.stdout.trim();
    if (r.code !== 0 || !id) throw new Error(outputError(r, 'git hash-object'));
    return id;
  }

  /**
   * git.status: `status --porcelain=v2 --branch -z -uall --find-renames` + `diff --numstat -z -M HEAD` (the empty tree for a repo
   * without commits, so unstaged edits of added files count too). One entry per path; `staged` = the index differs from HEAD for it;
   * additions/deletions = working tree vs HEAD, untracked files count their lines as additions, binary files 0/0 with binary:true.
   * Paths are repo-root relative. `head` is the abbreviated commit id.
   * Outside a repo: `{isRepo:false, ahead:0, behind:0, files:[], additions:0, deletions:0}` (no throw; `error` when git cannot run).
   */
  async status(cwd: string): Promise<GitStatus> {
    const empty: GitStatus = { isRepo: false, ahead: 0, behind: 0, files: [], additions: 0, deletions: 0 };
    let top;
    try {
      top = await this.run(cwd, ['rev-parse', '--show-toplevel']);
    } catch (e) {
      return { ...empty, error: errorText(e) };
    }
    const root = top.stdout.replace(/\r?\n$/, '');
    if (top.code !== 0 || !root) return empty;

    try {
      const st = await this.run(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--find-renames']);
      if (st.code !== 0) return { ...empty, isRepo: true, root, error: outputError(st, 'git status') };
      const parsed = parseStatusV2(st.stdout);
      const result: GitStatus = { isRepo: true, root, ahead: parsed.ahead, behind: parsed.behind, files: [], additions: 0, deletions: 0 };
      if (parsed.branch) result.branch = parsed.branch;
      if (parsed.oid) result.head = parsed.oid.slice(0, 7);
      if (parsed.upstream) result.upstream = parsed.upstream;

      const entries = mergeEntries(parsed.entries);
      let counts = new Map<string, LineCounts>();
      if (entries.some((e) => e.kind !== '?')) {
        const base = parsed.oid ? 'HEAD' : await this.emptyTree(root);
        const ns = await this.run(root, ['diff', '--numstat', '-z', '-M', '--no-color', '--no-ext-diff', base, '--']);
        if (ns.code === 0) counts = parseNumstat(ns.stdout);
      }
      const untracked = entries.filter((e) => e.kind === '?' && !e.path.endsWith('/')).slice(0, UNTRACKED_COUNT_MAX_FILES);
      const untrackedCounts = new Map<string, LineCounts>();
      await mapLimit(untracked, 16, async (e) => { untrackedCounts.set(e.path, await countUntracked(path.join(root, e.path))); });

      const tracked = new Set(entries.filter((e) => e.kind !== '?').map((e) => e.path));
      for (const e of entries) {
        let c = e.kind === '?' ? untrackedCounts.get(e.path) : counts.get(e.path);
        // A staged rename whose content was rewritten is no longer similar in the working tree: numstat then reports the
        // origin as a separate deletion. Fold it into the rename so the entry matches `diff HEAD -- <old> <new>`.
        const origin = e.oldPath !== undefined && !tracked.has(e.oldPath) ? counts.get(e.oldPath) : undefined;
        if (origin) {
          c = { additions: (c?.additions ?? 0) + origin.additions, deletions: (c?.deletions ?? 0) + origin.deletions, binary: !!(c?.binary || origin.binary) };
        }
        const change: GitFileChange = {
          path: e.path, status: statusLetter(e), staged: e.kind !== '?' && e.kind !== 'u' && e.xy[0] !== '.',
          unstaged: e.kind === '?' || e.kind === 'u' || e.xy[1] !== '.',
          additions: c?.additions ?? 0, deletions: c?.deletions ?? 0,
        };
        if (e.oldPath !== undefined) change.oldPath = e.oldPath;
        if (c?.binary) change.binary = true;
        result.files.push(change);
        result.additions += change.additions;
        result.deletions += change.deletions;
      }
      return result;
    } catch (e) {
      return { ...empty, isRepo: true, root, error: errorText(e) };
    }
  }

  /**
   * git.diff for one repo-root-relative path. `staged: true` -> `diff --cached` (HEAD vs index); `staged: false` -> `diff` (index vs
   * working tree); omitted -> `diff HEAD` (working tree vs HEAD, matching GitStatus counts). A staged rename diffs against its origin.
   * Untracked -> `diff --no-index /dev/null <path>` (nothing when staged:true). Truncated at maxPatchBytes.
   */
  async diff(cwd: string, p: string, opts?: { staged?: boolean }): Promise<GitDiff> {
    const rel = repoRelative(p);
    const root = await this.repoRoot(cwd);
    if (!root) throw new Error('Not a git repository');
    const staged = opts?.staged;
    const none: GitDiff = { path: p, patch: '', truncated: false, binary: false };

    const st = await this.run(root, ['--literal-pathspecs', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--', rel]);
    if (st.code !== 0) throw new Error(outputError(st, 'git status'));
    const parsed = parseStatusV2(st.stdout);
    const entries = parsed.entries.filter((e) => e.path === rel || e.path === `${rel}/`);
    if (entries.length === 0) return none;

    let args: string[];
    if (entries.every((e) => e.kind === '?')) {
      if (staged === true || entries[0].path.endsWith('/')) return none;
      args = ['diff', ...DIFF_FLAGS, '--no-index', '--', '/dev/null', rel];
    } else {
      const pathspec = [rel];
      const entry = entries.find((e) => e.kind !== '?');
      if (staged !== false && parsed.oid && entry?.xy[0] === 'A') {
        // A path-limited status cannot see renames; ask the index-vs-HEAD diff for this path's origin.
        const names = await this.run(root, ['diff', '--cached', '-M', '--name-status', '-z', '--no-color', 'HEAD', '--']);
        const t = names.code === 0 ? names.stdout.split('\0') : [];
        for (let i = 0; i < t.length; i++) {
          if (/^[RC]\d*$/.test(t[i]) && t[i + 2] === rel) { if (t[i][0] === 'R') pathspec.unshift(t[i + 1]); break; }
          if (/^[RC]/.test(t[i])) i += 2; else if (t[i]) i += 1;
        }
      }
      const range = staged === true ? ['--cached'] : staged === false ? [] : [parsed.oid ? 'HEAD' : await this.emptyTree(root)];
      args = ['--literal-pathspecs', 'diff', ...DIFF_FLAGS, '-M', ...range, '--', ...pathspec];
    }

    const r = await this.run(root, args, { maxBuffer: this.maxPatchBytes + 64 * 1024 });
    const { patch, truncated } = truncatePatch(r.stdout, this.maxPatchBytes);
    // --no-index exits 1 when the files differ; -1 = our buffer cap stopped a huge diff.
    if (r.code !== 0 && r.code !== 1 && !(r.code === -1 && truncated)) throw new Error(outputError(r, 'git diff'));
    return { path: p, patch, truncated, binary: isBinaryPatch(patch) };
  }

  /**
   * git.commit: commits with the message on stdin (`commit -F -`); never pushes. Hooks run; a failure returns `{ok:false, error}`.
   * - `staged`: exactly what is staged, as it is staged (`commit` with no add and no paths); nothing staged -> "Nothing is staged".
   * - No `paths` (or paths covering every change): `add -A` + `commit`.
   * - A subset: `add` for those paths whose working tree differs, then `commit --only -- <paths>` (a rename includes its origin), so other
   *   staged changes stay staged.
   * A commit that fails after its `add` puts the index file back as it was (copied before the add): a failed hook never changes what is
   * staged. Git's warnings on a successful commit (an embedded repository added as a gitlink, an identity git set up by itself,
   * line-ending conversions) come back in `warnings`.
   */
  async commit(cwd: string, message: string, paths?: string[], opts?: GitCommitOptions): Promise<GitCommitResult> {
    if (typeof message !== 'string' || !message.trim()) return { ok: false, error: 'Aborting commit due to empty commit message.' };
    const stagedOnly = opts?.staged === true;
    let rels: string[] | undefined;
    try {
      rels = stagedOnly ? undefined : paths?.map(repoRelative);
    } catch (e) {
      return { ok: false, error: errorText(e) };
    }
    const root = await this.repoRoot(cwd);
    if (!root) return { ok: false, error: 'Not a git repository' };

    const warnings: string[] = [];
    // `add` changes the index before the commit runs: when the commit then fails (a hook, signing), the index file goes back to the copy
    // taken before, byte for byte, so the staging stays as the user left it (partly staged files, intent-to-add, skip-worktree bits).
    let backup: IndexBackup | undefined;
    let added = false;
    const add = async (args: string[], o: { input?: string } = {}) => {
      backup ??= await this.backupIndex(root);
      const r = await this.run(root, args, { ...o, timeoutMs: COMMIT_TIMEOUT_MS });
      added = true;
      warnings.push(...gitWarnings(r.stderr));
      return r;
    };
    const restoreIndex = async () => {
      if (added && backup) await restoreIndexFile(backup);
    };

    try {
      const st = await this.run(root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--find-renames']);
      if (st.code !== 0) return { ok: false, error: outputError(st, 'git status') };
      const changed = mergeEntries(parseStatusV2(st.stdout).entries);
      if (changed.length === 0) return { ok: false, error: 'nothing to commit, working tree clean' };
      // `add` would mark a conflicted file resolved and commit its conflict markers: conflicts are resolved by the user, never here.
      const wantedPaths = rels ? new Set(rels.map((r) => r.replace(/\/$/, ''))) : undefined;
      const conflicted = changed.filter((e) => e.kind === 'u' && (!wantedPaths || wantedPaths.has(e.path)));
      if (conflicted.length > 0) {
        return { ok: false, error: `Resolve the merge conflict${conflicted.length === 1 ? ' in' : 's in'} ${conflicted.map((e) => e.path).join(', ')} before committing` };
      }

      let commitArgs = ['commit', '-F', '-'];
      if (stagedOnly) {
        if (!changed.some((e) => e.kind !== '?' && e.xy[0] !== '.')) return { ok: false, error: 'Nothing is staged' };
      } else if (!rels) {
        const r = await add(['add', '-A']);
        if (r.code !== 0) {
          await restoreIndex();
          return { ok: false, error: outputError(r, 'git add') };
        }
      } else {
        const wanted = new Set(rels.map((r) => r.replace(/\/$/, '')));
        const selected = changed.filter((e) => wanted.has(e.path.replace(/\/$/, '')) || (e.oldPath !== undefined && wanted.has(e.oldPath)));
        if (selected.length === 0) return { ok: false, error: 'nothing to commit: the selected files have no changes' };
        const toAdd = selected.filter(needsAdd).map((e) => e.path);
        if (toAdd.length > 0) {
          const r = await add(['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: toAdd.join('\0') });
          if (r.code !== 0) {
            await restoreIndex();
            return { ok: false, error: outputError(r, 'git add') };
          }
        }
        if (selected.length < changed.length) {
          // A path staged as new (or as a rename target) and then deleted from the working tree is in neither HEAD nor, after
          // the add, the index: `commit --only` would fail with "pathspec did not match". Its rename origin still commits.
          const vanished = (e: StatusEntry) => e.xy[1] === 'D' && (e.kind === '2' || e.xy[0] === 'A');
          const pathspec = [...new Set(selected.flatMap((e) => [...(e.oldPath !== undefined ? [e.oldPath] : []), ...(vanished(e) ? [] : [e.path])]))];
          if (pathspec.length === 0) {
            await restoreIndex();
            return { ok: false, error: 'nothing to commit: the selected files have no changes' };
          }
          commitArgs = ['--literal-pathspecs', 'commit', '-F', '-', '--only', '--', ...pathspec];
        }
      }

      const input = message.endsWith('\n') ? message : `${message}\n`;
      const c = await this.run(root, commitArgs, { input, timeoutMs: COMMIT_TIMEOUT_MS });
      if (c.code !== 0) {
        await restoreIndex();
        return { ok: false, error: outputError(c, 'git commit') };
      }
      warnings.push(...gitWarnings(c.stderr, c.stdout));
      const summary = c.stdout.split('\n')[0]?.trim() || undefined;
      const sha = await this.run(root, ['rev-parse', '--short', 'HEAD']);
      const commit = sha.code === 0 ? sha.stdout.trim() : /^\[.*? (?:\(root-commit\) )?([0-9a-f]{4,})\]/.exec(summary ?? '')?.[1];
      const result: GitCommitResult = { ok: true };
      if (commit) result.commit = commit;
      if (summary) result.summary = summary;
      const unique = [...new Set(warnings)];
      if (unique.length) result.warnings = unique.length > MAX_COMMIT_WARNINGS ? [...unique.slice(0, MAX_COMMIT_WARNINGS), `…and ${unique.length - MAX_COMMIT_WARNINGS} more`] : unique;
      return result;
    } catch (e) {
      await restoreIndex();
      return { ok: false, error: errorText(e) };
    }
  }

  /** The repository's index file and its bytes (null: no index yet); undefined when either can't be read. */
  private async backupIndex(root: string): Promise<IndexBackup | undefined> {
    try {
      const r = await this.run(root, ['rev-parse', '--git-path', 'index']);   // relative to root, or absolute in a linked worktree
      if (r.code !== 0 || !r.stdout.trim()) return undefined;
      const file = path.resolve(root, r.stdout.replace(/\n$/, ''));
      return { file, bytes: await fsp.readFile(file).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; }) };
    } catch {
      return undefined;
    }
  }

  /** git.branches: local branches (`refs/heads/*`) + current (undefined when detached or outside a repo). */
  async branches(cwd: string): Promise<GitBranches> {
    try {
      const [list, current] = await Promise.all([
        this.run(cwd, ['branch', '--list', '--no-color', '--sort=refname', '--format=%(refname)']),   // ignores branch.sort
        this.run(cwd, ['branch', '--show-current']),
      ]);
      const local = list.code === 0
        ? list.stdout.split('\n').filter((l) => l.startsWith('refs/heads/')).map((l) => l.slice('refs/heads/'.length))
        : [];
      const name = current.code === 0 ? current.stdout.trim() : '';
      return name ? { current: name, local } : { local };
    } catch {
      return { local: [] };
    }
  }

  /** `log -1 --format=%s%x00%ct`; null for a repo without commits (or outside a repo). `at` in epoch ms. */
  async lastCommit(cwd: string): Promise<{ subject: string; at: number } | null> {
    try {
      const r = await this.run(cwd, ['log', '-1', '--no-show-signature', '--no-color', '--format=%s%x00%ct']);
      if (r.code !== 0 || !r.stdout.includes('\0')) return null;
      const [subject, ct] = r.stdout.replace(/\n$/, '').split('\0');
      const at = Number(ct) * 1000;
      return Number.isFinite(at) ? { subject, at } : null;
    } catch {
      return null;
    }
  }

  /**
   * `ls-files --cached --others --exclude-standard -z` relative to cwd (FileService). Deduplicated (unmerged paths appear once).
   * A nested repository shows as `dir/`. Rejects outside a repo.
   */
  async listFiles(cwd: string): Promise<string[]> {
    const r = await this.run(cwd, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { maxBuffer: LIST_MAX_BUFFER });
    if (r.code !== 0) throw new Error(outputError(r, 'git ls-files'));
    return [...new Set(r.stdout.split('\0').filter(Boolean))];
  }

  /**
   * The untracked paths `.gitignore` excludes, relative to cwd (FileService: the tree shows them dimmed rather than hiding them).
   * `--directory` reports a wholly ignored folder as one `dir/` entry, so `node_modules` costs one line rather than its contents.
   * Rejects outside a repo.
   */
  async listIgnored(cwd: string): Promise<string[]> {
    const r = await this.run(cwd, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { maxBuffer: LIST_MAX_BUFFER });
    if (r.code !== 0) throw new Error(outputError(r, 'git ls-files --ignored'));
    return [...new Set(r.stdout.split('\0').filter(Boolean))];
  }

  /**
   * `worktree add -b <branch> -- <root>/<repoName>/<branchSlug> <baseBranch ?? current branch>` in the repo at `repo`.
   * branchSlug = branch with '/' -> '-'; `-2`, `-3`, … is appended when that directory already exists.
   * Returns `{path, branch, baseBranch, createdByApp: true}`.
   */
  async addWorktree(o: { repo: string; branch: string; baseBranch?: string; root: string }): Promise<WorktreeInfo> {
    assertNotOption(o.branch, 'branch name');
    if (o.baseBranch !== undefined) assertNotOption(o.baseBranch, 'base branch');
    if (!path.isAbsolute(o.root)) throw new Error(`Worktrees root must be absolute: ${o.root}`);
    const top = await this.repoRoot(o.repo);
    if (!top) throw new Error(`Not a git repository: ${o.repo}`);
    const valid = await this.run(top, ['check-ref-format', '--branch', o.branch]);
    if (valid.code !== 0 || o.branch.includes('@{')) throw new Error(`Invalid branch name: ${o.branch}`);

    let base = o.baseBranch;
    if (base === undefined) {
      const current = (await this.branches(top)).current;
      if (current) base = current;
      else {
        const head = await this.run(top, ['rev-parse', '--short', '--verify', '-q', 'HEAD']);
        if (head.code !== 0 || !head.stdout.trim()) throw new Error('The repository has no commits yet');
        base = head.stdout.trim();
      }
    }

    const parent = path.join(o.root, path.basename(top));
    const slug = o.branch.replace(/\//g, '-');
    const branchRef = `refs/heads/${o.branch}`;
    const hasBranch = async () => (await this.run(top, ['rev-parse', '--verify', '-q', branchRef])).code === 0;
    const startPoint = base;
    // Serialised per parent dir, so two branches with the same slug (`feat/x`, `feat-x`) never race for one directory.
    return this.serialised(parent, async () => {
      await fsp.mkdir(parent, { recursive: true });
      let n = 1;
      for (let attempt = 1; ; attempt++) {
        let target = path.join(parent, n === 1 ? slug : `${slug}-${n}`);
        while (await exists(target)) target = path.join(parent, `${slug}-${++n}`);
        const hadBranch = await hasBranch();
        const r = await this.run(top, ['worktree', 'add', '-b', o.branch, '--', target, startPoint], { timeoutMs: WORKTREE_TIMEOUT_MS });
        if (r.code === 0) return { path: target, branch: o.branch, baseBranch: startPoint, createdByApp: true };
        // `worktree add -b` creates the branch before it checks the target: never leave that branch behind. `branch -D`
        // refuses a branch checked out anywhere, so a worktree that was created (e.g. a failing post-checkout hook) keeps it.
        let cleaned = false;
        if (!hadBranch && await hasBranch()) cleaned = (await this.run(top, ['branch', '-D', o.branch])).code === 0;
        // Another process created the directory in the meantime: try the next suffix.
        if (cleaned && attempt < 5 && await exists(target)) { n++; continue; }
        throw new Error(outputError(r, 'git worktree add'));
      }
    });
  }

  /** Runs fn after every earlier call with the same key has settled. */
  private async serialised<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.locks.get(key) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => {});
    this.locks.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    }
  }

  /** `worktree list --porcelain -z` (plain `--porcelain` on git < 2.36). The main worktree comes first. */
  async listWorktrees(repo: string): Promise<{ path: string; branch?: string; head?: string }[]> {
    const z = await this.run(repo, ['worktree', 'list', '--porcelain', '-z']);
    if (z.code === 0) {
      const records: string[][] = [[]];
      for (const t of z.stdout.split('\0')) {
        if (t === '') { if (records[records.length - 1].length) records.push([]); } else records[records.length - 1].push(t);
      }
      return worktreesFromPorcelain(records);
    }
    const plain = await this.run(repo, ['worktree', 'list', '--porcelain']);
    if (plain.code !== 0) throw new Error(outputError(plain, 'git worktree list'));
    return worktreesFromPorcelain(plain.stdout.split(/\n\n+/).map((block) => block.split('\n').filter(Boolean)));
  }

  /**
   * Ignored, untracked entries under cwd: `ls-files --others --ignored --exclude-standard --directory -z` (a wholly ignored folder is one
   * `dir/` entry), sorted, at most `limit` (`truncated` when there are more). Paths are cwd-relative. Rejects outside a repo.
   */
  async ignoredFiles(cwd: string, limit: number = IGNORED_LIST_MAX): Promise<{ paths: string[]; truncated: boolean }> {
    const r = await this.run(cwd, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { maxBuffer: LIST_MAX_BUFFER });
    if (r.code !== 0) throw new Error(outputError(r, 'git ls-files'));
    const listed = [...new Set(r.stdout.split('\0').filter(Boolean))].sort();
    // git may list a folder (`logs/`) and files inside it: the folder entry covers them.
    const dirs = listed.filter((p) => p.endsWith('/'));
    const all = listed.filter((p) => !dirs.some((d) => p !== d && p.startsWith(d)));
    const max = Math.max(0, Math.floor(limit));
    return { paths: all.slice(0, max), truncated: all.length > max };
  }

  /**
   * What `worktree remove` deletes in the worktree at `worktreePath`: `changedFiles` (modified, staged, untracked; `status --porcelain=v2
   * -z -uall`, worktree-relative) and `ignoredFiles` (ignoredFiles). Rejects when git cannot inspect it (not a worktree, folder gone).
   */
  async worktreeRemovalPreview(worktreePath: string): Promise<{ changedFiles: string[]; ignoredFiles: string[]; ignoredTruncated: boolean }> {
    if (!path.isAbsolute(worktreePath)) throw new Error(`Worktree path must be absolute: ${worktreePath}`);
    const st = await this.run(worktreePath, ['status', '--porcelain=v2', '-z', '--untracked-files=all']);
    if (st.code !== 0) throw new Error(outputError(st, 'git status'));
    const changedFiles = mergeEntries(parseStatusV2(st.stdout).entries).map((e) => e.path);
    const ignored = await this.ignoredFiles(worktreePath);
    return { changedFiles, ignoredFiles: ignored.paths, ignoredTruncated: ignored.truncated };
  }

  /**
   * `worktree remove [--force] -- <path>`. Rejects when dirty (modified or untracked files) and not forced. Without `force` it also
   * rejects when the worktree holds ignored files: git would delete them without asking (the UI lists them first, then forces).
   * The branch is kept.
   */
  async removeWorktree(repo: string, worktreePath: string, opts?: { force?: boolean }): Promise<void> {
    if (!path.isAbsolute(worktreePath)) throw new Error(`Worktree path must be absolute: ${worktreePath}`);
    if (!opts?.force) {
      // A worktree git cannot inspect (its folder is gone) has nothing left to lose; `worktree remove` reports it.
      const ignored = await this.ignoredFiles(worktreePath, 3).catch(() => undefined);
      if (ignored?.paths.length) {
        throw new Error(`The worktree has ignored files that removing it deletes (${ignored.paths.join(', ')}${ignored.truncated ? ', …' : ''}); remove it with force to delete them`);
      }
    }
    const r = await this.run(repo, ['worktree', 'remove', ...(opts?.force ? ['--force'] : []), '--', worktreePath], { timeoutMs: WORKTREE_TIMEOUT_MS });
    if (r.code !== 0) throw new Error(outputError(r, 'git worktree remove'));
  }

  /** `clone -- <url> <parentDir>/<repo name from url>`; rejects if the target exists. Returns the new repo path. */
  async clone(url: string, parentDir: string): Promise<string> {
    assertNotOption(url, 'repository URL');
    if (/^(ext|fd)::/i.test(url.trim())) throw new Error('Unsupported repository URL');
    if (!path.isAbsolute(parentDir)) throw new Error(`Clone destination must be absolute: ${parentDir}`);
    const name = repoNameFromUrl(url);
    if (!name) throw new Error(`Cannot derive a directory name from ${url}`);
    const target = path.join(parentDir, name);
    if (await exists(target)) throw new Error(`${target} already exists`);
    await fsp.mkdir(parentDir, { recursive: true });
    const r = await this.run(parentDir, ['-c', 'protocol.ext.allow=never', 'clone', '--', url.trim(), target], { timeoutMs: CLONE_TIMEOUT_MS });
    if (r.code !== 0) throw new Error(outputError(r, 'git clone'));
    return target;
  }

  /**
   * Ref-counted debounced recursive watch of cwd's repo root (plus a linked worktree's git dir, which lives outside it), ignoring
   * .git/objects, .git/logs and node_modules; emits 'changed' (cwd). A steady stream of changes still emits every 4 debounce periods.
   */
  watch(cwd: string): void {
    const existing = this.watchers.get(cwd);
    if (existing) { existing.refs++; return; }
    const entry: WatchEntry = { refs: 1, closers: [], closed: false };
    this.watchers.set(cwd, entry);
    void this.startWatch(cwd, entry);
  }

  private async startWatch(cwd: string, entry: WatchEntry): Promise<void> {
    let root = cwd;
    let gitDir: string | undefined;
    let commonDir: string | undefined;
    try {
      const r = await this.run(cwd, ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir']);
      if (r.code === 0) {
        const [top, dir, common] = r.stdout.split('\n');
        if (top) root = top;
        if (dir) gitDir = dir;
        if (common) commonDir = path.resolve(cwd, common);
      }
    } catch { /* not a repo or git missing: watch cwd itself */ }
    if (entry.closed) return;
    const listener = (prefix: string) => (rel: string) => {
      const p = prefix + rel.replace(/\\/g, '/');
      if (p.split('/').includes('node_modules')) return;
      if (WATCH_IGNORED_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`))) return;
      this.schedule(cwd, entry);
    };
    const start = (dir: string, prefix: string) => {
      try { entry.closers.push(this.watchFn(dir, listener(prefix))); } catch { /* unwatchable dir: no events */ }
    };
    start(root, '');
    if (gitDir && path.relative(root, gitDir).startsWith('..')) start(gitDir, '.git/');
    // A linked worktree's branches and remote-tracking refs live in the main repository's git dir: a fetch or a commit there changes
    // ahead / behind here. Only ref changes count (not that checkout's index or objects).
    if (gitDir && commonDir && path.resolve(commonDir) !== path.resolve(gitDir)) {
      try {
        entry.closers.push(this.watchFn(commonDir, (rel) => {
          const p = rel.replace(/\\/g, '/');
          if (p === 'packed-refs' || p.startsWith('refs/') || p.startsWith('reftable/')) this.schedule(cwd, entry);
        }));
      } catch { /* unwatchable dir: no events */ }
    }
  }

  private schedule(cwd: string, entry: WatchEntry): void {
    if (entry.closed) return;
    const now = Date.now();
    entry.firstAt ??= now;
    if (entry.timer) clearTimeout(entry.timer);
    const wait = Math.max(0, Math.min(this.debounceMs, entry.firstAt + this.debounceMs * 4 - now));
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      entry.firstAt = undefined;
      if (!entry.closed) this.emit('changed', cwd);
    }, wait);
  }

  private closeWatch(entry: WatchEntry): void {
    entry.closed = true;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = undefined;
    for (const close of entry.closers.splice(0)) {
      try { close(); } catch { /* ignore */ }
    }
  }

  /** Decrements the ref count; closes the watcher at zero. Unknown cwd is a no-op. */
  unwatch(cwd: string): void {
    const entry = this.watchers.get(cwd);
    if (!entry) return;
    if (--entry.refs > 0) return;
    this.watchers.delete(cwd);
    this.closeWatch(entry);
  }

  /** Closes every watcher. */
  dispose(): void {
    for (const entry of this.watchers.values()) this.closeWatch(entry);
    this.watchers.clear();
  }
}
