// Scan every managed profile's projects/ for a project path; live-holder lookup (docs/ARCHITECTURE.md §5.8, TF 3.1–3.3, TF 3.9).
// Read-only: never writes, renames or deletes anything inside a profile.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Account, DiscoveredSession } from '@shared/models';
import { providerOf } from '@shared/providers';
import { extractFirstPrompt, extractTitle, projectSlug, readHeadTail } from './jsonl';

/** scanProject returns at most this many sessions (newest first). */
export const SCAN_MAX_SESSIONS = 200;
const HEAD_LINES = 40;
const TAIL_BYTES = 64 * 1024;          // the CLI re-appends title/last-prompt metadata at the end of a transcript
const CONCURRENCY = 16;
export const UNTITLED_SESSION = 'Untitled session';

/** One managed profile on disk. Exported because it is the ONE correct enumeration: distinct resolved dirs, first account wins. */
export interface Profile { configDir: string | null; accountId: string; dir: string }
interface Candidate { profile: Profile; sessionId: string; file: string; mtimeMs: number; size: number; fileKey: string }

function isErrno(err: unknown, ...codes: string[]): boolean {
  return codes.includes((err as NodeJS.ErrnoException)?.code ?? '');
}

async function readdirSafe(dir: string): Promise<import('node:fs').Dirent[]> {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function firstString(lists: any[][], key: string, fromEnd: boolean): string | undefined {
  for (const list of lists) {
    const n = list.length;
    for (let i = 0; i < n; i++) {
      const v = list[fromEnd ? n - 1 - i : i]?.[key];
      if (typeof v === 'string' && v) return v;
    }
  }
  return undefined;
}

/** True when `cwd` is `root` or inside it (string prefix on a `/` boundary). */
export function isSameOrInside(cwd: string, root: string): boolean {
  if (cwd === root) return true;
  return cwd.startsWith(root.endsWith('/') ? root : `${root}/`);
}

/**
 * Headcount's agents (a separate app, once MuxCode's Office mode) run in worktrees under `~/.headcount/`; their transcripts sit in
 * the same profiles when an account is shared. MuxCode never lists or imports them (owner decision 2026-11-03: neither app shows the
 * other's sessions), so none can be resumed here without the agent's appended description, deny rules and tool list.
 */
export function isHeadcountSession(cwd: string, home: string): boolean {
  return isSameOrInside(cwd, path.join(home, '.headcount'));
}

export class TranscriptIndex {
  private readonly home: string;
  private readonly accounts: () => Account[];

  constructor(o: { home: string; accounts: () => Account[] }) {
    this.home = o.home;
    this.accounts = o.accounts;
  }

  /**
   * One entry per distinct profile dir on disk (the default profile is <home>/.claude). The first account wins. Claude accounts only: a
   * Grok account's configDir is a Grok home, and its null is ~/.grok, so read as a Claude one it would claim ~/.claude (§2e).
   *
   * Public as `profileRoots()` because a storage sweep has to enumerate profiles the same way a scan does: two accounts can point at one
   * dir, and counting it twice would report every transcript in it twice and offer it for deletion twice.
   */
  profileRoots(): Profile[] {
    return this.profiles();
  }

  private profiles(): Profile[] {
    const seen = new Set<string>();
    const out: Profile[] = [];
    for (const a of this.accounts()) {
      if (providerOf(a) !== 'claude') continue;
      const dir = path.resolve(a.configDir ?? path.join(this.home, '.claude'));
      if (seen.has(dir)) continue;
      seen.add(dir);
      out.push({ configDir: a.configDir, accountId: a.id, dir });
    }
    return out;
  }

  /**
   * Transcripts for a project path across every managed profile: `projects/<slug>/*.jsonl` plus dirs whose name starts
   * with the slug prefix (subdirectories, in-repo worktrees such as `.claude/worktrees/x`, long-slug siblings; TF 3.2, 3.3).
   * Top-level `*.jsonl` only. A session is kept only when its recorded cwd is `projectPath` or inside it, which removes
   * sibling-name false positives (`harbor-web` for `harbor`). Newest first, capped at SCAN_MAX_SESSIONS.
   * The path is realpath'd first (the CLI slugs and records the realpath, TF 3.2); a path that no longer exists is used as given,
   * and a relative or empty path gives [].
   * One file reached through two profiles (a shared or symlinked `projects/`, TF 3.7) is listed once, for the first account.
   * The same session id in two different files (a copied transcript) gives two entries: key rows by `transcriptPath`.
   */
  async scanProject(inputPath: string): Promise<DiscoveredSession[]> {
    if (typeof inputPath !== 'string' || !path.isAbsolute(inputPath)) return [];
    const projectPath = await fsp.realpath(inputPath).catch(() => path.resolve(inputPath));
    const slug = projectSlug(projectPath);
    const unhashed = projectPath.replace(/[^a-zA-Z0-9]/g, '-');
    // A long slug ends in its own hash; children share only the 200-char prefix (TF 3.3 step 1).
    const prefix = unhashed.length > 200 ? `${unhashed.slice(0, 200)}-` : `${slug}-`;

    // Collected per profile and flattened in account order, so "first account wins" below is deterministic.
    const perProfile = await Promise.all(this.profiles().map(async (profile) => {
      const root = path.join(profile.dir, 'projects');
      const dirs = (await readdirSafe(root))
        .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && (d.name === slug || d.name.startsWith(prefix)))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const perDir = await Promise.all(dirs.map(async (d) => {
        const dir = path.join(root, d.name);
        const out: Candidate[] = [];
        for (const f of await readdirSafe(dir)) {
          if (!f.name.endsWith('.jsonl') || f.name.startsWith('agent-')) continue;   // agent-*.jsonl: legacy top-level sidechains
          if (!f.isFile() && !f.isSymbolicLink()) continue;
          const file = path.join(dir, f.name);
          try {
            const st = await fsp.stat(file);
            if (!st.isFile()) continue;
            out.push({ profile, sessionId: f.name.slice(0, -'.jsonl'.length), file, mtimeMs: st.mtimeMs, size: st.size, fileKey: st.ino ? `${st.dev}:${st.ino}` : file });
          } catch {
            /* vanished or unreadable */
          }
        }
        return out;
      }));
      return perDir.flat();
    }));
    const seenFiles = new Set<string>();
    const candidates: Candidate[] = [];
    for (const c of perProfile.flat()) {
      if (seenFiles.has(c.fileKey)) continue;
      seenFiles.add(c.fileKey);
      candidates.push(c);
    }

    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

    // Read newest first in small batches and stop once the cap is reached.
    const found: DiscoveredSession[] = [];
    let next = 0;
    let overflow = 0;
    while (next < candidates.length && found.length < SCAN_MAX_SESSIONS) {
      const batch = candidates.slice(next, next + CONCURRENCY);
      next += batch.length;
      const results = await Promise.all(batch.map((c) => this.describe(c, projectPath)));
      for (const r of results) {
        if (!r) continue;
        if (found.length < SCAN_MAX_SESSIONS) found.push(r);
        else overflow++;
      }
    }
    const unread = candidates.length - next;
    if (overflow + unread > 0) {
      console.warn(`[TranscriptIndex] scanProject: listing the newest ${SCAN_MAX_SESSIONS} sessions; ${overflow + unread} older transcript(s) not listed`);
    }
    return found;
  }

  /**
   * Every transcript under every managed profile, whatever project it belongs to — `scanProject` without its two filters (no slug match
   * on the directory name, no "the recorded cwd is inside this project" test). It is what a storage review needs and a project view
   * never did: the sessions nobody claims are exactly the ones no project path would lead you to.
   *
   * `keep` decides which ids are worth reading: the head/tail read is the expensive part, so it is paid only for the rows that will be
   * shown. Everything else is kept from `scanProject`: the `dev:ino` dedupe (one file reached through two profiles is listed once),
   * batched concurrency, the bounded head/tail read, and newest-first order.
   *
   * Every filesystem error is still swallowed per directory, so the counts come back with it: `onDisk` is what was seen, `truncated`
   * says the cap was hit, and `unreadable` names the directories that could not be listed — an empty answer must not read as "nothing".
   */
  async scanAll(o: { keep(sessionId: string, file: string): boolean; limit?: number }): Promise<{
    sessions: DiscoveredSession[]; onDisk: number; truncated: boolean; unreadable: { path: string; reason: string }[];
  }> {
    const limit = Number.isInteger(o.limit) && (o.limit as number) > 0 ? (o.limit as number) : SCAN_MAX_SESSIONS;
    const unreadable: { path: string; reason: string }[] = [];
    const readdirReporting = async (dir: string): Promise<import('node:fs').Dirent[]> => {
      try {
        return await fsp.readdir(dir, { withFileTypes: true });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') unreadable.push({ path: dir, reason: code === 'EACCES' ? 'MuxCode is not allowed to read it.' : `MuxCode could not read it (${code ?? 'unknown error'}).` });
        return [];
      }
    };

    const perProfile = await Promise.all(this.profiles().map(async (profile) => {
      const root = path.join(profile.dir, 'projects');
      const dirs = (await readdirReporting(root)).filter((d) => d.isDirectory() || d.isSymbolicLink());
      const perDir = await Promise.all(dirs.map(async (d) => {
        const dir = path.join(root, d.name);
        const out: Candidate[] = [];
        for (const f of await readdirReporting(dir)) {
          if (!f.name.endsWith('.jsonl') || f.name.startsWith('agent-')) continue;
          if (!f.isFile() && !f.isSymbolicLink()) continue;
          const file = path.join(dir, f.name);
          try {
            const st = await fsp.stat(file);
            if (!st.isFile()) continue;
            out.push({ profile, sessionId: f.name.slice(0, -'.jsonl'.length), file, mtimeMs: st.mtimeMs, size: st.size, fileKey: st.ino ? `${st.dev}:${st.ino}` : file });
          } catch {
            /* vanished or unreadable */
          }
        }
        return out;
      }));
      return perDir.flat();
    }));

    const seenFiles = new Set<string>();
    const all: Candidate[] = [];
    for (const c of perProfile.flat()) {
      if (seenFiles.has(c.fileKey)) continue;
      seenFiles.add(c.fileKey);
      all.push(c);
    }
    const onDisk = all.length;
    const wanted = all.filter((c) => o.keep(c.sessionId, c.file));
    wanted.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    const truncated = wanted.length > limit;

    const found: DiscoveredSession[] = [];
    let next = 0;
    while (next < wanted.length && found.length < limit) {
      const batch = wanted.slice(next, next + CONCURRENCY);
      next += batch.length;
      // No project to test the cwd against here, so `describe` is called with the recorded cwd's own root: it only has to parse.
      const results = await Promise.all(batch.map((c) => this.describe(c, '/')));
      for (const r of results) if (r && found.length < limit) found.push(r);
    }
    return { sessions: found, onDisk, truncated, unreadable };
  }

  private async describe(c: Candidate, projectPath: string): Promise<DiscoveredSession | undefined> {
    let head: any[];
    let tail: any[];
    try {
      ({ head, tail } = await readHeadTail(c.file, HEAD_LINES, TAIL_BYTES));
    } catch {
      return undefined;
    }
    const firstChain = head.find((r) => typeof r?.uuid === 'string' && typeof r?.type === 'string');
    if (firstChain?.isSidechain === true) return undefined;
    const cwd = firstString([head, tail], 'cwd', false);
    if (!cwd || !isSameOrInside(cwd, projectPath) || isHeadcountSession(cwd, this.home)) return undefined;
    const firstPrompt = extractFirstPrompt(head, tail);
    const session: DiscoveredSession = {
      configDir: c.profile.configDir,
      accountId: c.profile.accountId,
      sessionId: c.sessionId,
      transcriptPath: c.file,
      cwd,
      title: extractTitle(head, tail) || UNTITLED_SESSION,
      lastModified: c.mtimeMs,
      sizeBytes: c.size,
    };
    if (firstPrompt) session.firstPrompt = firstPrompt;
    const gitBranch = firstString([tail, head], 'gitBranch', true);
    if (gitBranch) session.gitBranch = gitBranch;
    const entrypoint = firstString([head, tail], 'entrypoint', false);
    if (entrypoint) session.entrypoint = entrypoint;
    return session;
  }

  /**
   * Live CLI processes holding `sessionId` in any managed profile (§0 rule 6, TF 3.5 step 3.4, TF 3.9): reads
   * `sessions/<pid>.json` and probes each pid with kill(pid, 0) (EPERM counts as alive). The CLI's own registry is per profile.
   */
  async findLiveHolders(sessionId: string): Promise<{ configDir: string | null; pid: number }[]> {
    if (typeof sessionId !== 'string' || !sessionId) return [];
    const perProfile = await Promise.all(this.profiles().map(async (profile) => {
      const out: { configDir: string | null; pid: number }[] = [];
      const dir = path.join(profile.dir, 'sessions');
      for (const f of await readdirSafe(dir)) {
        const m = /^(\d+)\.json$/.exec(f.name);   // skips the secret <pid>.<sha>.key files (never read)
        if (!m) continue;
        let entry: any;
        try {
          entry = JSON.parse(await fsp.readFile(path.join(dir, f.name), 'utf8'));
        } catch {
          continue;
        }
        if (entry?.sessionId !== sessionId) continue;
        const pid = Number.isSafeInteger(entry.pid) && entry.pid > 0 ? entry.pid : Number(m[1]);
        if (!(pid > 0) || !isAlive(pid)) continue;
        out.push({ configDir: profile.configDir, pid });
      }
      return out;
    }));
    return perProfile.flat();
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return isErrno(err, 'EPERM');
  }
}
