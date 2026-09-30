// GitService (ARCHITECTURE §5.11) against real temp repositories (git on PATH), plus injected exec/watch where timing matters.
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GitFileChange } from '@shared/models';
import { GitService, type GitExec, type GitServiceOptions } from '../../../../src/main/git/GitService';
import { makeGitFixture, type GitFixture } from './gitFixture';

let fx: GitFixture;
const services: GitService[] = [];

beforeAll(() => { fx = makeGitFixture(); });
afterAll(() => fx.cleanup());
afterEach(() => {
  for (const s of services.splice(0)) s.dispose();
  vi.useRealTimers();
});

function service(o: Partial<GitServiceOptions> = {}): GitService {
  const s = new GitService({ baseEnv: fx.baseEnv, ...o });
  services.push(s);
  return s;
}

const byPath = (files: GitFileChange[]) => Object.fromEntries(files.map((f) => [f.path, f]));
let repoSeq = 0;
const uniq = (name: string) => `${name}-${++repoSeq}`;

describe('env and exec', () => {
  it('strips repository-selecting and SDK variables, sets GIT_OPTIONAL_LOCKS / GIT_TERMINAL_PROMPT, never uses a shell string', async () => {
    const calls: { args: string[]; cwd: string; env: Record<string, string> }[] = [];
    const exec: GitExec = async (args, o) => { calls.push({ args, cwd: o.cwd, env: o.env }); return { code: 0, stdout: '/Users/alex/Projects/harbor\n', stderr: '' }; };
    const s = service({ exec, baseEnv: () => ({ ...fx.baseEnv(), GIT_COMMON_DIR: '/x', GIT_CEILING_DIRECTORIES: '/', CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work', ANTHROPIC_API_KEY: 'placeholder' }) });
    await expect(s.repoRoot('/Users/alex/Projects/harbor/src')).resolves.toBe('/Users/alex/Projects/harbor');
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(['rev-parse', '--show-toplevel']);
    expect(calls[0].cwd).toBe('/Users/alex/Projects/harbor/src');
    const env = calls[0].env;
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_CEILING_DIRECTORIES', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_CLIENT_APP', 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS']) {
      expect(env, key).not.toHaveProperty(key);
    }
    expect(env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GIT_CONFIG_GLOBAL).toBe(fx.gitconfig);
  });

  it('repoRoot is null outside a repository, for a missing cwd and when git cannot start', async () => {
    const outside = path.join(fx.dir, uniq('plain'));
    mkdirSync(outside);
    await expect(service().repoRoot(outside)).resolves.toBeNull();
    await expect(service().repoRoot(path.join(fx.dir, 'missing'))).resolves.toBeNull();
    await expect(service({ gitBinary: path.join(fx.dir, 'no-such-git') }).repoRoot(outside)).resolves.toBeNull();
  });
});

describe('info', () => {
  it('reports version and the global identity', async () => {
    const info = await service().info();
    expect(info.installed).toBe(true);
    expect(info.version).toMatch(/^\d+\.\d+/);
    expect(info.userName).toBe('Alex');
    expect(info.userEmail).toBe('alex@example.com');
  });

  it('is cached after the first call', async () => {
    const exec = vi.fn<GitExec>(async (args) => {
      if (args[0] === '--version') return { code: 0, stdout: 'git version 2.55.0\n', stderr: '' };
      return args.includes('user.name') ? { code: 0, stdout: 'Alex\n', stderr: '' } : { code: 1, stdout: '', stderr: '' };
    });
    const s = service({ exec });
    expect(await s.info()).toEqual({ installed: true, version: '2.55.0', userName: 'Alex' });
    await s.info();
    expect(exec).toHaveBeenCalledTimes(3);
  });

  it('installed:false when git cannot start', async () => {
    await expect(service({ gitBinary: path.join(fx.dir, 'no-such-git') }).info()).resolves.toEqual({ installed: false });
  });
});

describe('status', () => {
  it('outside a repository returns the empty shape without throwing', async () => {
    const outside = path.join(fx.dir, uniq('plain'));
    mkdirSync(outside);
    await expect(service().status(outside)).resolves.toEqual({ isRepo: false, ahead: 0, behind: 0, files: [], additions: 0, deletions: 0 });
    const missing = await service().status(path.join(fx.dir, 'missing-dir'));
    expect(missing.isRepo).toBe(false);
    expect(missing.files).toEqual([]);
  });

  it('merges porcelain v2 entries with numstat: modified, deleted, renamed, staged+unstaged, added, untracked, binary', async () => {
    const repo = fx.initRepo(uniq('harbor'), {
      'mod.txt': 'a\nb\nc\n', 'del.txt': 'x\ny\n', 'old.txt': 'r1\nr2\nr3\nr4\n', 'both.txt': '1\n', 'gone.txt': 'q\n',
      'img.bin': Buffer.from([0, 1, 2, 3]), 'dir with space/file one.txt': 'one\n',
    });
    fx.write(repo, 'mod.txt', 'a\nB\nc\nd\n');
    rmSync(path.join(repo, 'del.txt'));
    fx.git(repo, ['mv', 'old.txt', 'new.txt']);
    fx.write(repo, 'both.txt', '1\n2\n');
    fx.git(repo, ['add', 'both.txt']);
    fx.write(repo, 'both.txt', '1\n2\n3\n');
    fx.git(repo, ['rm', '-q', 'gone.txt']);
    fx.write(repo, 'added.txt', 'new\n');
    fx.git(repo, ['add', 'added.txt']);
    fx.write(repo, 'img.bin', Buffer.from([0, 9, 9, 9, 9]));
    fx.write(repo, 'untracked.txt', 'u1\nu2\nu3');        // no trailing newline: still 3 lines
    fx.write(repo, 'sub/deep/n.txt', 'n\n');
    fx.write(repo, 'new.bin', Buffer.from([1, 0, 2]));
    fx.write(repo, 'dir with space/file one.txt', 'one\ntwo\n');

    const st = await service().status(repo);
    expect(st.isRepo).toBe(true);
    expect(st.root).toBe(repo);
    expect(st.branch).toBe('main');
    expect(st.head).toMatch(/^[0-9a-f]{7}$/);
    expect(st.upstream).toBeUndefined();
    expect([st.ahead, st.behind]).toEqual([0, 0]);
    expect(st.error).toBeUndefined();

    const files = byPath(st.files);
    expect(st.files).toHaveLength(Object.keys(files).length);   // one entry per path
    expect(files['mod.txt']).toEqual({ path: 'mod.txt', status: 'M', staged: false, unstaged: true, additions: 2, deletions: 1 });
    expect(files['del.txt']).toEqual({ path: 'del.txt', status: 'D', staged: false, unstaged: true, additions: 0, deletions: 2 });
    expect(files['new.txt']).toEqual({ path: 'new.txt', oldPath: 'old.txt', status: 'R', staged: true, unstaged: false, additions: 0, deletions: 0 });
    expect(files['old.txt']).toBeUndefined();
    // vs HEAD, not staged+unstaged sums; staged, then edited again: in both lists
    expect(files['both.txt']).toEqual({ path: 'both.txt', status: 'M', staged: true, unstaged: true, additions: 2, deletions: 0 });
    expect(files['gone.txt']).toEqual({ path: 'gone.txt', status: 'D', staged: true, unstaged: false, additions: 0, deletions: 1 });
    expect(files['added.txt']).toEqual({ path: 'added.txt', status: 'A', staged: true, unstaged: false, additions: 1, deletions: 0 });
    expect(files['img.bin']).toEqual({ path: 'img.bin', status: 'M', staged: false, unstaged: true, additions: 0, deletions: 0, binary: true });
    expect(files['untracked.txt']).toEqual({ path: 'untracked.txt', status: '?', staged: false, unstaged: true, additions: 3, deletions: 0 });
    expect(files['sub/deep/n.txt']).toEqual({ path: 'sub/deep/n.txt', status: '?', staged: false, unstaged: true, additions: 1, deletions: 0 });
    expect(files['new.bin']).toEqual({ path: 'new.bin', status: '?', staged: false, unstaged: true, additions: 0, deletions: 0, binary: true });
    expect(files['dir with space/file one.txt']).toMatchObject({ status: 'M', additions: 1, deletions: 0 });

    expect(st.additions).toBe(st.files.reduce((n, f) => n + f.additions, 0));
    expect(st.deletions).toBe(st.files.reduce((n, f) => n + f.deletions, 0));
    expect(st.additions).toBe(2 + 2 + 1 + 3 + 1 + 1);
    expect(st.deletions).toBe(1 + 2 + 1);
  });

  it('reports repo-root-relative paths from a subdirectory cwd and ignores a poisoned GIT_DIR', async () => {
    const repo = fx.initRepo(uniq('tempo'), { 'src/app.ts': 'x\n', 'README.md': 'r\n' });
    fx.write(repo, 'README.md', 'r\nmore\n');
    const st = await service().status(path.join(repo, 'src'));
    expect(st.root).toBe(repo);
    expect(st.files.map((f) => f.path)).toEqual(['README.md']);
  });

  it('upstream, ahead and behind', async () => {
    const origin = fx.initRepo(uniq('origin'), { 'a.txt': 'a\n' });
    const clone = path.join(fx.dir, uniq('clone'));
    fx.git(fx.dir, ['clone', '-q', origin, clone]);
    fx.write(clone, 'l1.txt', '1\n'); fx.git(clone, ['add', '-A']); fx.git(clone, ['commit', '-q', '-m', 'local 1']);
    fx.write(clone, 'l2.txt', '2\n'); fx.git(clone, ['add', '-A']); fx.git(clone, ['commit', '-q', '-m', 'local 2']);
    fx.write(origin, 'o.txt', 'o\n'); fx.git(origin, ['add', '-A']); fx.git(origin, ['commit', '-q', '-m', 'remote']);
    fx.git(clone, ['fetch', '-q']);
    const st = await service().status(clone);
    expect(st).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, files: [] });
  });

  it('a repository without commits counts staged and unstaged lines of added files', async () => {
    const repo = fx.initRepo(uniq('nimbus'));
    fx.write(repo, 'a.txt', 'a\n');
    fx.git(repo, ['add', 'a.txt']);
    fx.write(repo, 'a.txt', 'a\nA\n');
    fx.write(repo, 'b.txt', 'b\n');
    const st = await service().status(repo);
    expect(st.head).toBeUndefined();
    expect(st.branch).toBe('main');
    expect(byPath(st.files)).toEqual({
      'a.txt': { path: 'a.txt', status: 'A', staged: true, unstaged: true, additions: 2, deletions: 0 },
      'b.txt': { path: 'b.txt', status: '?', staged: false, unstaged: true, additions: 1, deletions: 0 },
    });
  });

  it('unmerged paths are U; detached HEAD has no branch', async () => {
    const repo = fx.initRepo(uniq('conflict'), { 'c.txt': 'base\n' });
    fx.git(repo, ['checkout', '-q', '-b', 'other']);
    fx.write(repo, 'c.txt', 'other\n'); fx.git(repo, ['commit', '-q', '-am', 'other']);
    fx.git(repo, ['checkout', '-q', 'main']);
    fx.write(repo, 'c.txt', 'mainline\n'); fx.git(repo, ['commit', '-q', '-am', 'main']);
    expect(() => fx.git(repo, ['merge', 'other'])).toThrow();
    const st = await service().status(repo);
    expect(st.files).toEqual([expect.objectContaining({ path: 'c.txt', status: 'U', staged: false })]);
    // commit never stages a conflicted file (add would mark it resolved and commit the markers)
    expect(await service().commit(repo, 'merge', undefined)).toEqual({ ok: false, error: 'Resolve the merge conflict in c.txt before committing' });
    expect(await service().commit(repo, 'merge', ['c.txt'])).toMatchObject({ ok: false });
    expect((await service().status(repo)).files).toEqual([expect.objectContaining({ path: 'c.txt', status: 'U' })]);

    fx.git(repo, ['merge', '--abort']);
    fx.git(repo, ['checkout', '-q', '--detach']);
    const detached = await service().status(repo);
    expect(detached.branch).toBeUndefined();
    expect(detached.head).toMatch(/^[0-9a-f]{7}$/);
  });
});

describe('diff', () => {
  let repo: string;
  beforeAll(() => {
    repo = fx.initRepo(uniq('lumen'), {
      'mod.txt': 'a\nb\nc\n', 'both.txt': '1\n', 'old.txt': 'r1\nr2\nr3\nr4\n', 'img.bin': Buffer.from([0, 1, 2]), 'same.txt': 's\n',
      'docs/notes *.md': 'n\n', 'docs/notes a.md': 'n\n',
    });
    fx.write(repo, 'mod.txt', 'a\nB\nc\nd\n');
    fx.write(repo, 'both.txt', '1\n2\n');
    fx.git(repo, ['add', 'both.txt']);
    fx.write(repo, 'both.txt', '1\n2\n3\n');
    fx.git(repo, ['mv', 'old.txt', 'new.txt']);
    fx.write(repo, 'img.bin', Buffer.from([0, 7, 7]));
    fx.write(repo, 'untracked.txt', 'u1\nu2\n');
    fx.write(repo, 'untracked.bin', Buffer.from([0, 0, 1]));
    fx.write(repo, 'docs/notes *.md', 'n\nchanged\n');
    fx.write(repo, 'docs/notes a.md', 'n\nalso changed\n');
  });

  it('defaults to working tree vs HEAD; staged:true is HEAD vs index; staged:false is index vs working tree', async () => {
    const s = service();
    const mod = await s.diff(repo, 'mod.txt');
    expect(mod).toMatchObject({ path: 'mod.txt', truncated: false, binary: false });
    expect(mod.patch).toContain('--- a/mod.txt');
    expect(mod.patch).toMatch(/^-b$/m);
    expect(mod.patch).toMatch(/^\+B$/m);
    expect(mod.patch).toMatch(/^\+d$/m);

    const all = (await s.diff(repo, 'both.txt')).patch;
    expect(all).toMatch(/^\+2$/m);
    expect(all).toMatch(/^\+3$/m);
    const staged = (await s.diff(repo, 'both.txt', { staged: true })).patch;
    expect(staged).toMatch(/^\+2$/m);
    expect(staged).not.toMatch(/^\+3$/m);
    const unstaged = (await s.diff(repo, 'both.txt', { staged: false })).patch;
    expect(unstaged).toMatch(/^\+3$/m);
    expect(unstaged).not.toMatch(/^\+2$/m);
  });

  it('untracked files diff against /dev/null; nothing is staged for them', async () => {
    const s = service();
    const d = await s.diff(repo, 'untracked.txt');
    expect(d.binary).toBe(false);
    expect(d.patch).toContain('new file mode');
    expect(d.patch).toContain('+++ b/untracked.txt');
    expect(d.patch).toMatch(/^\+u1$/m);
    expect((await s.diff(repo, 'untracked.txt', { staged: false })).patch).toMatch(/^\+u2$/m);
    expect(await s.diff(repo, 'untracked.txt', { staged: true })).toEqual({ path: 'untracked.txt', patch: '', truncated: false, binary: false });
  });

  it('detects binary patches (tracked and untracked)', async () => {
    const s = service();
    expect((await s.diff(repo, 'img.bin')).binary).toBe(true);
    expect((await s.diff(repo, 'untracked.bin')).binary).toBe(true);
    expect((await s.diff(repo, 'mod.txt')).binary).toBe(false);
  });

  it('shows a staged rename against its origin', async () => {
    const d = await service().diff(repo, 'new.txt');
    expect(d.patch).toContain('rename from old.txt');
    expect(d.patch).toContain('rename to new.txt');
    expect((await service().diff(repo, 'new.txt', { staged: true })).patch).toContain('rename from old.txt');
  });

  it('an unchanged path has an empty patch; pathspec magic characters are literal', async () => {
    expect((await service().diff(repo, 'same.txt')).patch).toBe('');
    const star = (await service().diff(repo, 'docs/notes *.md')).patch;
    expect(star).toMatch(/^\+changed$/m);
    expect(star).not.toContain('also changed');
  });

  it('truncates patches over maxPatchBytes at a line boundary', async () => {
    const big = fx.initRepo(uniq('big'), { 'keep.txt': 'k\n' });
    fx.write(big, 'large.txt', Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n'));
    const small = await service({ maxPatchBytes: 2000 }).diff(big, 'large.txt');
    expect(small.truncated).toBe(true);
    expect(Buffer.byteLength(small.patch)).toBeLessThanOrEqual(2000);
    expect(small.patch.endsWith('\n')).toBe(true);
    expect(small.patch).toMatch(/^\+line 0$/m);

    // Output far beyond the exec buffer: the process is stopped and the collected prefix is still returned.
    fx.write(big, 'huge.txt', 'x'.repeat(200) + '\n'.repeat(1) + Array.from({ length: 20000 }, (_, i) => `row ${i} ${'y'.repeat(60)}`).join('\n'));
    const huge = await service({ maxPatchBytes: 1000 }).diff(big, 'huge.txt');
    expect(huge.truncated).toBe(true);
    expect(Buffer.byteLength(huge.patch)).toBeLessThanOrEqual(1000);

    const full = await service().diff(big, 'large.txt');
    expect(full.truncated).toBe(false);
  });

  it('rejects paths that are absolute, contain .. or are empty, and cwds outside a repository', async () => {
    const s = service();
    for (const bad of ['../outside.txt', '/etc/hosts', 'docs/../../x', '', 'a/..']) {
      await expect(s.diff(repo, bad), bad).rejects.toThrow();
    }
    const outside = path.join(fx.dir, uniq('plain'));
    mkdirSync(outside);
    await expect(s.diff(outside, 'a.txt')).rejects.toThrow(/Not a git repository/);
  });
});

describe('commit', () => {
  it('stages everything and commits with the message on stdin; returns the short sha and summary', async () => {
    const repo = fx.initRepo(uniq('commit-all'), { 'a.txt': 'a\n', 'gone.txt': 'g\n' });
    fx.write(repo, 'a.txt', 'a\nb\n');
    fx.write(repo, 'new file.txt', 'n\n');
    rmSync(path.join(repo, 'gone.txt'));
    const message = 'feat: add "routines" with $HOME and `ticks`\n\nBody line one\n# not a comment strip target';
    const res = await service().commit(repo, message);
    expect(res.ok).toBe(true);
    expect(res.commit).toBe(fx.git(repo, ['rev-parse', '--short', 'HEAD']).trim());
    expect(res.summary).toMatch(/^\[main [0-9a-f]+\] feat: add "routines" with \$HOME and `ticks`$/);
    expect(fx.git(repo, ['log', '-1', '--format=%B']).trim()).toBe(message);
    expect((await service().status(repo)).files).toEqual([]);
    expect(fx.git(repo, ['show', '--name-status', '--format=', 'HEAD']).trim().split('\n').sort())
      .toEqual(['A\tnew file.txt', 'D\tgone.txt', 'M\ta.txt']);
  });

  it('commits only the given paths (plus a rename origin) and leaves other staged changes staged', async () => {
    const repo = fx.initRepo(uniq('commit-some'), { 'a.txt': 'a\n', 'b.txt': 'b\n', 'old.txt': 'o1\no2\no3\n', 'gone.txt': 'g\n' });
    fx.write(repo, 'a.txt', 'a\nA\n');
    fx.write(repo, 'b.txt', 'b\nB\n');
    fx.git(repo, ['add', 'b.txt']);
    fx.write(repo, 'c.txt', 'c\n');
    fx.git(repo, ['mv', 'old.txt', 'new.txt']);
    fx.git(repo, ['rm', '-q', 'gone.txt']);
    const res = await service().commit(repo, 'Commit selected files', ['a.txt', 'c.txt', 'new.txt', 'gone.txt']);
    expect(res).toMatchObject({ ok: true });
    expect(fx.git(repo, ['show', '-M', '--name-status', '--format=', 'HEAD']).trim().split('\n').sort())
      .toEqual(['A\tc.txt', 'D\tgone.txt', 'M\ta.txt', 'R100\told.txt\tnew.txt']);
    const left = (await service().status(repo)).files;
    expect(left).toEqual([{ path: 'b.txt', status: 'M', staged: true, unstaged: false, additions: 1, deletions: 0 }]);
  });

  it('returns hook failures as {ok:false, error} and leaves HEAD alone', async () => {
    const repo = fx.initRepo(uniq('commit-hook'), { 'a.txt': 'a\n' });
    const head = fx.git(repo, ['rev-parse', 'HEAD']).trim();
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho "lint failed: 2 problems" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    fx.write(repo, 'a.txt', 'a\nb\n');
    const res = await service().commit(repo, 'Should not land');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('lint failed: 2 problems');
    expect(fx.git(repo, ['rev-parse', 'HEAD']).trim()).toBe(head);
  });

  it('never pushes', async () => {
    const bare = path.join(fx.dir, uniq('remote.git'));
    const repo = fx.initRepo(uniq('commit-push'), { 'a.txt': 'a\n' });
    fx.git(fx.dir, ['clone', '-q', '--bare', repo, bare]);
    fx.git(repo, ['remote', 'add', 'origin', bare]);
    fx.git(repo, ['fetch', '-q', 'origin']);
    fx.git(repo, ['branch', '-q', '--set-upstream-to=origin/main']);
    const remoteHead = fx.git(bare, ['rev-parse', 'main']).trim();
    fx.write(repo, 'a.txt', 'a\nb\n');
    expect((await service().commit(repo, 'Local only')).ok).toBe(true);
    expect(fx.git(bare, ['rev-parse', 'main']).trim()).toBe(remoteHead);
    expect((await service().status(repo)).ahead).toBe(1);
  });

  it('refuses empty messages, clean trees, unchanged selections, unsafe paths and non-repos', async () => {
    const repo = fx.initRepo(uniq('commit-refuse'), { 'a.txt': 'a\n' });
    const s = service();
    expect(await s.commit(repo, 'nothing changed')).toMatchObject({ ok: false, error: expect.stringContaining('nothing to commit') });
    fx.write(repo, 'a.txt', 'a\nb\n');
    expect(await s.commit(repo, '  \n')).toMatchObject({ ok: false });
    expect(await s.commit(repo, 'wrong file', ['other.txt'])).toMatchObject({ ok: false });
    expect(await s.commit(repo, 'escape', ['../a.txt'])).toMatchObject({ ok: false });
    const outside = path.join(fx.dir, uniq('plain'));
    mkdirSync(outside);
    expect(await s.commit(outside, 'x')).toEqual({ ok: false, error: 'Not a git repository' });
    expect(fx.git(repo, ['rev-list', '--count', 'HEAD']).trim()).toBe('1');
  });
});

describe('branches, lastCommit, listFiles', () => {
  it('lists local branches and the current one', async () => {
    const repo = fx.initRepo(uniq('branches'), { 'a.txt': 'a\n' });
    fx.git(repo, ['branch', 'feat/routines']);
    fx.git(repo, ['branch', 'session/availability-sync']);
    expect(await service().branches(repo)).toEqual({ current: 'main', local: ['feat/routines', 'main', 'session/availability-sync'] });
    fx.git(repo, ['checkout', '-q', '--detach']);
    expect(await service().branches(repo)).toEqual({ local: ['feat/routines', 'main', 'session/availability-sync'] });
    const outside = path.join(fx.dir, uniq('plain'));
    mkdirSync(outside);
    expect(await service().branches(outside)).toEqual({ local: [] });
    const unborn = fx.initRepo(uniq('unborn'));
    expect(await service().branches(unborn)).toEqual({ current: 'main', local: [] });
  });

  it('lastCommit returns the subject and committer time in ms, null without commits or outside a repo', async () => {
    const repo = fx.initRepo(uniq('last'));
    expect(await service().lastCommit(repo)).toBeNull();
    fx.write(repo, 'a.txt', 'a\n');
    fx.git(repo, ['add', '-A']);
    fx.git(repo, ['commit', '-q', '-m', 'Add availability sync', '-m', 'body'], { env: { GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z' } });
    expect(await service().lastCommit(repo)).toEqual({ subject: 'Add availability sync', at: Date.parse('2026-01-02T03:04:05Z') });
    expect(await service().lastCommit(path.join(fx.dir, 'missing'))).toBeNull();
  });

  it('listFiles returns tracked and untracked files without ignored ones, relative to cwd', async () => {
    const repo = fx.initRepo(uniq('ls'), { '.gitignore': 'dist/\n*.log\n', 'src/app.ts': 'a\n', 'README.md': 'r\n' });
    fx.write(repo, 'src/new.ts', 'n\n');
    fx.write(repo, 'dist/bundle.js', 'b\n');
    fx.write(repo, 'debug.log', 'l\n');
    expect((await service().listFiles(repo)).sort()).toEqual(['.gitignore', 'README.md', 'src/app.ts', 'src/new.ts']);
    expect((await service().listFiles(path.join(repo, 'src'))).sort()).toEqual(['app.ts', 'new.ts']);
    const outside = path.join(fx.dir, uniq('plain'));
    mkdirSync(outside);
    await expect(service().listFiles(outside)).rejects.toThrow();
  });
});

describe('worktrees', () => {
  it('creates <root>/<repoName>/<branchSlug> from the current branch, lists and removes it (dirty needs force)', async () => {
    const repo = fx.initRepo(uniq('harbor'), { 'a.txt': 'a\n' });
    const root = path.join(fx.dir, uniq('worktrees'));
    const s = service();
    const wt = await s.addWorktree({ repo, branch: 'session/availability-sync', root });
    expect(wt).toEqual({ path: path.join(root, path.basename(repo), 'session-availability-sync'), branch: 'session/availability-sync', baseBranch: 'main', createdByApp: true });
    expect(existsSync(path.join(wt.path, 'a.txt'))).toBe(true);
    expect(fx.git(wt.path, ['branch', '--show-current']).trim()).toBe('session/availability-sync');

    const list = await s.listWorktrees(repo);
    expect(list[0]).toMatchObject({ path: repo, branch: 'main' });
    expect(list).toContainEqual({ path: wt.path, branch: 'session/availability-sync', head: expect.stringMatching(/^[0-9a-f]{40}$/) });

    fx.write(wt.path, 'scratch.txt', 'untracked\n');
    await expect(s.removeWorktree(repo, wt.path)).rejects.toThrow(/untracked|modified/);
    expect(existsSync(wt.path)).toBe(true);
    await s.removeWorktree(repo, wt.path, { force: true });
    expect(existsSync(wt.path)).toBe(false);
    expect((await s.listWorktrees(repo)).map((w) => w.path)).toEqual([repo]);
    expect((await s.branches(repo)).local).toContain('session/availability-sync');   // the branch is kept
  });

  it('adds a numeric suffix when the directory exists, honours baseBranch, and removes clean worktrees without force', async () => {
    const repo = fx.initRepo(uniq('tempo'), { 'a.txt': 'a\n' });
    fx.git(repo, ['checkout', '-q', '-b', 'feat/base']);
    fx.write(repo, 'base.txt', 'b\n'); fx.git(repo, ['add', '-A']); fx.git(repo, ['commit', '-q', '-m', 'base']);
    const baseHead = fx.git(repo, ['rev-parse', 'HEAD']).trim();
    fx.git(repo, ['checkout', '-q', 'main']);
    const root = path.join(fx.dir, uniq('worktrees'));
    mkdirSync(path.join(root, path.basename(repo), 'feat-x'), { recursive: true });

    const s = service();
    const wt = await s.addWorktree({ repo, branch: 'feat/x', baseBranch: 'feat/base', root });
    expect(wt.path).toBe(path.join(root, path.basename(repo), 'feat-x-2'));
    expect(wt.baseBranch).toBe('feat/base');
    expect(fx.git(wt.path, ['rev-parse', 'HEAD']).trim()).toBe(baseHead);
    await s.removeWorktree(repo, wt.path);
    expect(existsSync(wt.path)).toBe(false);
  });

  it('lists what removal deletes and refuses ignored files without force (git would delete them silently)', async () => {
    const repo = fx.initRepo(uniq('dune'), { '.gitignore': 'node_modules/\n.env\n*.log\n', 'a.txt': 'a\n' });
    const root = path.join(fx.dir, uniq('worktrees'));
    const s = service();
    const wt = await s.addWorktree({ repo, branch: 'session/ignored', root });
    expect(await s.worktreeRemovalPreview(wt.path)).toEqual({ changedFiles: [], ignoredFiles: [], ignoredTruncated: false });

    fx.write(wt.path, 'node_modules/left-pad/index.js', 'module.exports = 1;\n');
    fx.write(wt.path, 'node_modules/left-pad/package.json', '{}\n');
    fx.write(wt.path, '.env', 'API_URL=http://localhost\n');
    fx.write(wt.path, 'logs/debug.log', 'x\n');
    expect(await s.ignoredFiles(wt.path)).toEqual({ paths: ['.env', 'logs/', 'node_modules/'], truncated: false });
    expect(await s.ignoredFiles(wt.path, 2)).toEqual({ paths: ['.env', 'logs/'], truncated: true });
    fx.write(wt.path, 'a.txt', 'changed\n');
    fx.write(wt.path, 'notes.md', 'new\n');
    expect(await s.worktreeRemovalPreview(wt.path)).toEqual({ changedFiles: ['a.txt', 'notes.md'], ignoredFiles: ['.env', 'logs/', 'node_modules/'], ignoredTruncated: false });

    fx.git(wt.path, ['checkout', '--', 'a.txt']);
    rmSync(path.join(wt.path, 'notes.md'));
    // clean apart from ignored files: plain `git worktree remove` would delete them; the service refuses without force
    await expect(s.removeWorktree(repo, wt.path)).rejects.toThrow(/ignored files .*\(\.env, logs\/, node_modules\/\)/);
    expect(existsSync(path.join(wt.path, '.env'))).toBe(true);
    await s.removeWorktree(repo, wt.path, { force: true });
    expect(existsSync(wt.path)).toBe(false);
    await expect(s.worktreeRemovalPreview(wt.path)).rejects.toThrow();
    await expect(s.worktreeRemovalPreview('relative')).rejects.toThrow(/absolute/);
  });

  it('rejects option-like or invalid branch names and existing branches', async () => {
    const repo = fx.initRepo(uniq('nimbus'), { 'a.txt': 'a\n' });
    const root = path.join(fx.dir, uniq('worktrees'));
    const s = service();
    await expect(s.addWorktree({ repo, branch: '-f', root })).rejects.toThrow(/Invalid branch/);
    await expect(s.addWorktree({ repo, branch: 'bad..name', root })).rejects.toThrow(/Invalid branch/);
    await expect(s.addWorktree({ repo, branch: 'ok', baseBranch: '--orphan', root })).rejects.toThrow(/Invalid base/);
    await expect(s.addWorktree({ repo, branch: 'main', root })).rejects.toThrow(/already exists/);
    await expect(s.addWorktree({ repo, branch: 'x', root: 'relative/root' })).rejects.toThrow(/absolute/);
    await expect(s.removeWorktree(repo, 'relative/path')).rejects.toThrow(/absolute/);
  });
});

describe('clone', () => {
  it('clones into <parent>/<name from url> and refuses existing targets and option-like URLs', async () => {
    const origin = fx.initRepo(uniq('origin'), { 'a.txt': 'a\n' }, 'Seed commit');
    const bare = path.join(fx.dir, uniq('studio') + '.git');
    fx.git(fx.dir, ['clone', '-q', '--bare', origin, bare]);
    const parent = path.join(fx.dir, uniq('Projects'));
    const s = service();

    const target = await s.clone(bare, parent);
    expect(target).toBe(path.join(parent, path.basename(bare, '.git')));
    expect((await s.lastCommit(target))?.subject).toBe('Seed commit');
    await expect(s.clone(bare, parent)).rejects.toThrow(/already exists/);
    await expect(s.clone('--upload-pack=touch /tmp/x', parent)).rejects.toThrow(/Invalid repository URL/);
    await expect(s.clone('ext::sh -c touch% /tmp/x', parent)).rejects.toThrow(/Unsupported/);
    await expect(s.clone(origin, 'relative')).rejects.toThrow(/absolute/);
  });
});

describe('watch', () => {
  type FakeWatcher = { dir: string; cb: (rel: string) => void; closed: boolean };
  function fakeWatch() {
    const watchers: FakeWatcher[] = [];
    const watch = (dir: string, cb: (rel: string) => void) => {
      const w = { dir, cb, closed: false };
      watchers.push(w);
      return () => { w.closed = true; };
    };
    return { watchers, watch };
  }

  it('debounces changes, ignores .git/objects, .git/logs and node_modules, and emits the watched cwd', async () => {
    const repo = fx.initRepo(uniq('watch'), { 'a.txt': 'a\n' });
    const { watchers, watch } = fakeWatch();
    const s = service({ watch, watchDebounceMs: 300 });
    const events: string[] = [];
    s.on('changed', (cwd: string) => events.push(cwd));
    s.watch(repo);
    await vi.waitFor(() => expect(watchers).toHaveLength(1));
    expect(watchers[0].dir).toBe(repo);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const [w] = watchers;
    w.cb('src/a.ts');
    vi.advanceTimersByTime(100);
    w.cb('src/b.ts');
    vi.advanceTimersByTime(299);
    expect(events).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(events).toEqual([repo]);

    for (const ignored of ['.git/objects/ab/cdef', '.git/logs/HEAD', 'node_modules/pkg/index.js', 'packages/app/node_modules/x.js', '.git/fsmonitor--daemon/cookies/1']) {
      w.cb(ignored);
    }
    vi.advanceTimersByTime(2000);
    expect(events).toHaveLength(1);

    w.cb('.git/index');
    vi.advanceTimersByTime(300);
    expect(events).toEqual([repo, repo]);
  });

  it('a steady stream of changes still emits within four debounce periods', async () => {
    const repo = fx.initRepo(uniq('watch-stream'), { 'a.txt': 'a\n' });
    const { watchers, watch } = fakeWatch();
    const s = service({ watch, watchDebounceMs: 300 });
    const events: number[] = [];
    s.watch(repo);
    await vi.waitFor(() => expect(watchers).toHaveLength(1));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    s.on('changed', () => events.push(Date.now()));
    const start = Date.now();
    for (let t = 0; t < 2000; t += 100) {
      watchers[0].cb('build/output.txt');
      vi.advanceTimersByTime(100);
    }
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0] - start).toBeLessThanOrEqual(1200);
  });

  it('is ref-counted; unwatch cancels a pending emit; dispose closes everything', async () => {
    const repo = fx.initRepo(uniq('watch-ref'), { 'a.txt': 'a\n' });
    const other = fx.initRepo(uniq('watch-other'), { 'a.txt': 'a\n' });
    const { watchers, watch } = fakeWatch();
    const s = service({ watch, watchDebounceMs: 50 });
    const events: string[] = [];
    s.on('changed', (cwd: string) => events.push(cwd));
    s.watch(repo);
    s.watch(repo);
    s.watch(other);
    await vi.waitFor(() => expect(watchers).toHaveLength(2));
    const mine = watchers.find((w) => w.dir === repo)!;
    const theirs = watchers.find((w) => w.dir === other)!;
    s.unwatch(repo);
    expect(mine.closed).toBe(false);
    mine.cb('a.txt');
    s.unwatch(repo);
    expect(mine.closed).toBe(true);
    await new Promise((r) => setTimeout(r, 120));
    expect(events).toEqual([]);
    s.unwatch('/Users/alex/Projects/unknown');   // no-op
    expect(theirs.closed).toBe(false);
    s.dispose();
    expect(theirs.closed).toBe(true);
  });

  it('never starts a watcher when unwatched before the repo root resolves', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const exec: GitExec = async () => { await gate; return { code: 0, stdout: '/Users/alex/Projects/harbor\n/Users/alex/Projects/harbor/.git\n', stderr: '' }; };
    const { watchers, watch } = fakeWatch();
    const s = service({ exec, watch });
    s.watch('/Users/alex/Projects/harbor');
    s.unwatch('/Users/alex/Projects/harbor');
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(watchers).toEqual([]);
  });

  it('watches the repo root for a subdirectory cwd; a linked worktree: its git dir and the refs of the main repository', async () => {
    const repo = fx.initRepo(uniq('watch-wt'), { 'src/a.ts': 'a\n' });
    const { watchers, watch } = fakeWatch();
    const s = service({ watch, watchDebounceMs: 20 });
    const events: string[] = [];
    s.on('changed', (cwd: string) => events.push(cwd));

    const sub = path.join(repo, 'src');
    s.watch(sub);
    await vi.waitFor(() => expect(watchers).toHaveLength(1));
    expect(watchers[0].dir).toBe(repo);

    const wt = await s.addWorktree({ repo, branch: 'session/watch', root: path.join(fx.dir, uniq('worktrees')) });
    s.watch(wt.path);
    await vi.waitFor(() => expect(watchers).toHaveLength(4));
    expect(watchers[1].dir).toBe(wt.path);
    expect(watchers[2].dir).toBe(path.join(repo, '.git', 'worktrees', path.basename(wt.path)));
    expect(watchers[3].dir).toBe(path.join(repo, '.git'));
    watchers[2].cb('index');
    await vi.waitFor(() => expect(events).toEqual([wt.path]));
    watchers[0].cb('src/a.ts');
    await vi.waitFor(() => expect(events).toEqual([wt.path, sub]));

    // The main repository's git dir: a fetch there (remote-tracking refs, packed refs) refreshes the worktree; its index and objects don't.
    for (const noise of ['index', 'objects/ab/cdef', 'logs/HEAD', 'FETCH_HEAD', 'worktrees/other/index']) watchers[3].cb(noise);
    await new Promise((r) => setTimeout(r, 120));
    expect(events).toEqual([wt.path, sub]);
    watchers[3].cb('refs/remotes/origin/main');
    await vi.waitFor(() => expect(events).toEqual([wt.path, sub, wt.path]));
    watchers[3].cb('packed-refs');
    await vi.waitFor(() => expect(events).toEqual([wt.path, sub, wt.path, wt.path]));
  });

  it('default recursive fs.watch reports real file changes', async () => {
    const repo = fx.initRepo(uniq('watch-fs'), { 'a.txt': 'a\n' });
    const s = service({ watchDebounceMs: 50 });
    const events: string[] = [];
    s.on('changed', (cwd: string) => events.push(cwd));
    s.watch(repo);
    let n = 0;
    await vi.waitFor(() => {
      writeFileSync(path.join(repo, 'src-change.txt'), String(n++));
      expect(events).toContain(repo);
    }, { timeout: 8000, interval: 250 });
    s.unwatch(repo);
  });
});

describe('symlinks in status', () => {
  it('counts an untracked symlink as one line and never follows it', async () => {
    const repo = fx.initRepo(uniq('links'), { 'a.txt': 'a\n' });
    const outside = fx.write(fx.dir, `${uniq('outside')}/big.txt`, 'x\n'.repeat(100));
    symlinkSync(outside, path.join(repo, 'link.txt'));
    const st = await service().status(repo);
    expect(st.files).toEqual([{ path: 'link.txt', status: '?', staged: false, unstaged: true, additions: 1, deletions: 0 }]);
  });
});
