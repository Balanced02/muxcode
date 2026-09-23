// Recently used git repositories on this machine (docs/ARCHITECTURE.md §5.13, DESIGN §6.4 "Recent projects", §6.5 "Projects").
// Read-only: scans settings.reposRoots for dirs containing `.git`. Paths are realpaths, as projects.add stores them, so a listed repo
// matches its project even under a symlinked projects folder (or macOS /var → /private/var).

import type { Dirent } from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { RecentRepo } from '@shared/models';
import type { GitService } from '../git/GitService';

export interface RecentReposOptions {
  roots: () => string[];           // settings.reposRoots
  git: GitService;
  maxDepth?: number;               // default 3 (root = depth 0); never descends into a repo, node_modules or dot-dirs
  limit?: number;                  // default 20
  ttlMs?: number;                  // cache for list(); default 60_000
  now?: () => number;
}

/** Directory names never descended into (besides dot-dirs). `Library` keeps a scan of $HOME out of app containers. */
const SKIP_DIRS = new Set(['node_modules', 'Library']);
/** Upper bounds per scan (all roots together), so a root like $HOME or a slow network volume cannot stall first launch. */
const MAX_DIRS_VISITED = 20_000;
const SCAN_BUDGET_MS = 10_000;
const READDIR_CONCURRENCY = 16;
const GIT_CONCURRENCY = 4;

interface Found { path: string; activityAt: number }
interface Scan { at: number; repos: RecentRepo[]; counts: Map<string, number>; roots: string[] }
/** Shared by every root of one scan. */
interface Budget { visited: number; deadline: number }

/** A bare repository (`HEAD` + `objects/` + `refs/`, no work tree): not a project, and its object tree is not walked. */
const isBareRepo = (entries: Dirent[]): boolean =>
  entries.some((e) => e.name === 'HEAD' && e.isFile())
  && entries.some((e) => e.name === 'objects' && e.isDirectory())
  && entries.some((e) => e.name === 'refs' && e.isDirectory());

async function mtimeMs(p: string): Promise<number | null> {
  try { return (await fsp.stat(p)).mtimeMs; } catch { return null; }
}

/** Newest mtime of HEAD / index in the repo's git dir (`.git` dir, or the `gitdir:` a `.git` file points at). */
async function repoActivity(repo: string, gitEntry: Dirent): Promise<number> {
  let gitDir = path.join(repo, '.git');
  if (!gitEntry.isDirectory()) {
    try {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(await fsp.readFile(gitDir, 'utf8'));
      if (m) gitDir = path.resolve(repo, m[1]);
    } catch { /* unreadable .git file: fall back to its own mtime */ }
  }
  const times = await Promise.all([mtimeMs(path.join(gitDir, 'HEAD')), mtimeMs(path.join(gitDir, 'index'))]);
  const best = Math.max(...times.map((t) => t ?? -Infinity));
  return Number.isFinite(best) ? best : (await mtimeMs(gitDir)) ?? 0;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

export class RecentRepos {
  private readonly o: RecentReposOptions;
  private readonly maxDepth: number;
  private readonly limit: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private cache?: Scan;
  private pending?: { key: string; promise: Promise<Scan> };

  constructor(o: RecentReposOptions) {
    this.o = o;
    this.maxDepth = o.maxDepth ?? 3;
    this.limit = o.limit ?? 20;
    this.ttlMs = o.ttlMs ?? 60_000;
    this.now = o.now ?? Date.now;
  }

  /** projects.recentRepos: top `limit` repos by recent activity (mtime of .git/HEAD, .git/index), then branch + last commit. Cached for ttlMs. */
  async list(o?: { refresh?: boolean }): Promise<RecentRepo[]> {
    return (await this.scan(o?.refresh === true)).repos;
  }

  /** For setup.scan: the list plus the root holding the most repos (ScanResult.reposRoot). */
  async discover(): Promise<{ repos: RecentRepo[]; reposRoot?: string }> {
    const scan = await this.scan(false);
    let reposRoot: string | undefined;
    let most = 0;
    for (const root of scan.roots) {
      const n = scan.counts.get(root) ?? 0;
      if (n > most) { most = n; reposRoot = root; }
    }
    return reposRoot ? { repos: scan.repos, reposRoot } : { repos: scan.repos };
  }

  private scan(refresh: boolean): Promise<Scan> {
    const roots = [...new Set(this.o.roots())];
    const key = roots.join('\0');
    const fresh = this.cache && this.now() - this.cache.at < this.ttlMs && this.cache.roots.join('\0') === key;
    if (!refresh && fresh && this.cache) return Promise.resolve(this.cache);
    // Concurrent callers share one scan, but only for the same roots (a scan for the previous roots would be stale).
    if (this.pending?.key === key) return this.pending.promise;
    const promise: Promise<Scan> = this.runScan(roots).finally(() => {
      if (this.pending?.promise === promise) this.pending = undefined;
    });
    this.pending = { key, promise };
    return promise;
  }

  private async runScan(roots: string[]): Promise<Scan> {
    const found = new Map<string, Found>();
    const counts = new Map<string, number>();
    const budget: Budget = { visited: 0, deadline: this.now() + SCAN_BUDGET_MS };
    for (const root of roots) {
      const repos = await this.findRepos(root, budget);
      counts.set(root, repos.length);
      for (const r of repos) if (!found.has(r.path)) found.set(r.path, r);
    }
    const top = [...found.values()]
      .sort((a, b) => b.activityAt - a.activityAt || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .slice(0, this.limit);
    const repos = await mapLimit(top, GIT_CONCURRENCY, async (r): Promise<RecentRepo> => {
      const repo: RecentRepo = { path: r.path, name: path.basename(r.path) };
      const [branches, last] = await Promise.all([
        this.o.git.branches(r.path).catch(() => null),
        this.o.git.lastCommit(r.path).catch(() => null),
      ]);
      if (branches?.current) repo.branch = branches.current;
      if (last) { repo.lastCommitSubject = last.subject; repo.lastCommitAt = last.at; }
      return repo;
    });
    const scan: Scan = { at: this.now(), repos, counts, roots };
    this.cache = scan;
    return scan;
  }

  /**
   * Repos under one root, breadth first to maxDepth. A dir with a `.git` entry is a repo and is not descended into; neither is a
   * bare repository. Stops when the scan's dir or time budget is spent.
   */
  private async findRepos(root: string, budget: Budget): Promise<Found[]> {
    if (!path.isAbsolute(root)) return [];
    const out: Found[] = [];
    // One realpath per root is enough: symlinks below it are never followed, so every path joined under it is a realpath too. A root
    // that can't be resolved (missing, unreadable) keeps its resolved form; its readdir fails anyway.
    let level = [await fsp.realpath(root).catch(() => path.resolve(root))];
    for (let depth = 0; level.length > 0 && depth <= this.maxDepth; depth++) {
      const next: string[] = [];
      await mapLimit(level, READDIR_CONCURRENCY, async (dir) => {
        if (budget.visited >= MAX_DIRS_VISITED || this.now() > budget.deadline) return;
        budget.visited++;
        let entries: Dirent[];
        try {
          entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        const git = entries.find((e) => e.name === '.git' && (e.isDirectory() || e.isFile()));
        if (git) {
          out.push({ path: dir, activityAt: await repoActivity(dir, git) });
          return;
        }
        if (depth === this.maxDepth || isBareRepo(entries)) return;
        for (const e of entries) {
          if (budget.visited + next.length >= MAX_DIRS_VISITED) break;   // the rest could never be read anyway
          // Dirent.isDirectory() is false for symlinks, so linked dirs (and loops) are never followed.
          if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) next.push(path.join(dir, e.name));
        }
      });
      level = next.sort();
    }
    return out;
  }
}

/** Default settings.reposRoots: the existing ones of <home>/Projects, <home>/Developer, <home>/code, <home>/src, in that order. */
export function defaultReposRoots(home: string, exists: (p: string) => boolean): string[] {
  return ['Projects', 'Developer', 'code', 'src'].map((d) => `${home.replace(/\/+$/, '')}/${d}`).filter((p) => exists(p));
}
