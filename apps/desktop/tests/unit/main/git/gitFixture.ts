// Temp git repositories for GitService / FileService / RecentRepos tests. Never touches the real HOME or global git config:
// test-side git runs with GIT_CONFIG_GLOBAL=/dev/null + explicit identity; the service gets a temp HOME and a temp global config.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeTempDir } from '../../../fixtures/home.mjs';

export interface GitFixture {
  /** Temp root (realpath). */
  dir: string;
  home: string;
  gitconfig: string;
  /** baseEnv for GitService: temp HOME + global config, plus repository-selecting variables that must be stripped. */
  baseEnv: () => Record<string, string | undefined>;
  /** Test-side git (no global/system config, identity via -c). Returns stdout. */
  git: (cwd: string, args: string[], o?: { env?: Record<string, string>; input?: string }) => string;
  /** `git init -b main` + optional files + an initial commit when files are given. Returns the repo path. */
  initRepo: (rel: string, files?: Record<string, string | Buffer>, message?: string) => string;
  write: (repo: string, rel: string, content: string | Buffer) => string;
  cleanup: () => void;
}

export function makeGitFixture(prefix = 'muxcode-git-'): GitFixture {
  const dir = makeTempDir(prefix);
  const home = path.join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const gitconfig = path.join(home, '.gitconfig');
  writeFileSync(gitconfig, '[user]\n\tname = Alex\n\temail = alex@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');

  const testEnv = (extra?: Record<string, string>): Record<string, string> => ({
    PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, LANG: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra,
  });

  const git: GitFixture['git'] = (cwd, args, o) => execFileSync('git', ['-c', 'user.name=Alex', '-c', 'user.email=alex@example.com', ...args], {
    cwd, env: testEnv(o?.env), encoding: 'utf8', input: o?.input, stdio: ['pipe', 'pipe', 'pipe'],
  });

  const write: GitFixture['write'] = (repo, rel, content) => {
    const full = path.join(repo, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
    return full;
  };

  const initRepo: GitFixture['initRepo'] = (rel, files, message = 'Initial commit') => {
    const repo = path.join(dir, rel);
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q', '-b', 'main']);
    if (files && Object.keys(files).length > 0) {
      for (const [name, content] of Object.entries(files)) write(repo, name, content);
      git(repo, ['add', '-A']);
      git(repo, ['commit', '-q', '-m', message]);
    }
    return repo;
  };

  return {
    dir, home, gitconfig, git, initRepo, write,
    baseEnv: () => ({
      PATH: process.env.PATH, HOME: home, USER: 'alex', LANG: 'C', GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1',
      // Set when the app or `npm test` runs inside a git hook; GitService must remove them (§5.11).
      GIT_DIR: path.join(dir, 'poison', '.git'), GIT_WORK_TREE: path.join(dir, 'poison'), GIT_INDEX_FILE: path.join(dir, 'poison', 'index'),
    }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
