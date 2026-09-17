// Which `git` GitService runs (docs/ARCHITECTURE.md §5.10 "Git binary", §5.11). `sanitizePath` puts /usr/bin first for the CLI's
// `security` lookup (TF 1.3), and /usr/bin/git is Apple's installer stub: it shadows a Homebrew git, and without the Command Line
// Tools it only prints "xcrun: error: invalid active developer path" (and may open the install dialog). So the app resolves an
// absolute git once at startup from the captured login-shell PATH, preferring the first git that is not the stub.

import { execFile } from 'node:child_process';
import { accessSync, constants as fsConstants, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

/** Apple's git shim: it runs the Command Line Tools' git when they are installed, else it offers to install them. */
export const APPLE_GIT_STUB = '/usr/bin/git';
/** Checked after the PATH entries, so a launchd-minimal PATH (app started from Finder) still finds a Homebrew git. */
export const EXTRA_GIT_DIRS: readonly string[] = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];

export interface GitBinaryResolution {
  /** Absolute path GitService runs (`/usr/bin/git` when nothing better exists; `git` when not even the stub exists). */
  path: string;
  /** User-facing notice when git cannot work (no Command Line Tools behind the stub, or no git at all). */
  notice?: string;
}

export interface GitBinaryDeps {
  isExecutable?: (p: string) => boolean;
  realpath?: (p: string) => string;
  /** True when `xcode-select -p` succeeds (the Command Line Tools or Xcode are installed, so the stub works). */
  developerToolsInstalled?: () => Promise<boolean>;
}

function defaultIsExecutable(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultRealpath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** `xcode-select -p` exits 0 and prints the active developer dir when the tools are installed (never shows a dialog). */
export function xcodeSelectOk(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile('/usr/bin/xcode-select', ['-p'], { timeout: 5_000, encoding: 'utf8' }, (err, stdout) => {
        resolve(!err && typeof stdout === 'string' && stdout.trim().startsWith('/'));
      });
    } catch {
      resolve(false);
    }
  });
}

/** Candidate dirs in order: the absolute PATH entries as the login shell has them, then EXTRA_GIT_DIRS; no duplicates. */
export function gitSearchDirs(pathValue: string | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (d: string) => {
    const dir = d.length > 1 ? d.replace(/\/+$/, '') : d;
    if (!dir.startsWith('/') || seen.has(dir)) return;
    seen.add(dir);
    out.push(dir);
  };
  for (const d of (pathValue ?? '').split(':')) add(d);
  for (const d of EXTRA_GIT_DIRS) add(d);
  return out;
}

export async function resolveGitBinary(pathValue: string | undefined, deps: GitBinaryDeps = {}): Promise<GitBinaryResolution> {
  const isExecutable = deps.isExecutable ?? defaultIsExecutable;
  const realpath = deps.realpath ?? defaultRealpath;
  let stub: string | undefined;
  for (const dir of gitSearchDirs(pathValue)) {
    const candidate = path.join(dir, 'git');
    if (!isExecutable(candidate)) continue;
    if (candidate === APPLE_GIT_STUB || realpath(candidate) === APPLE_GIT_STUB) {
      stub ??= candidate;
      continue;
    }
    return { path: candidate };
  }
  if (stub) {
    if (await (deps.developerToolsInstalled ?? xcodeSelectOk)().catch(() => false)) return { path: stub };
    return {
      path: stub,
      notice: 'Git is not installed: /usr/bin/git is only Apple\'s installer stub. Run "xcode-select --install" (or install Git with Homebrew), '
        + 'then restart MuxCode. The Git tab, Changes panel and worktrees need it.',
    };
  }
  return { path: 'git', notice: 'Git was not found on this Mac. Install it with "xcode-select --install" or Homebrew, then restart MuxCode.' };
}
