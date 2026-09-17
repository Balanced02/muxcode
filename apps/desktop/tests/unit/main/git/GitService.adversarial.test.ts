// Adversarial GitService tests (ARCHITECTURE §5.11): hostile file names, renames with edits, bare repos, unborn branches,
// hooks, worktree collisions, watcher disposal, and proof that nothing is run through a shell or ever pushes/fetches.
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GitFileChange } from '@shared/models';
import { GitService, type GitExec, type GitServiceOptions } from '../../../../src/main/git/GitService';
import { makeGitFixture, type GitFixture } from './gitFixture';

let fx: GitFixture;
const services: GitService[] = [];

beforeAll(() => { fx = makeGitFixture('muxcode-git-adv-'); });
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
let seq = 0;
const uniq = (name: string) => `${name}-${++seq}`;

/** A real execFile-based exec that records every argv (to prove what is and is not run). */
function recordingExec(calls: string[][]): GitExec {
  return (args, o) => new Promise((resolve, reject) => {
    calls.push(args);
    const child = execFile('git', args, { cwd: o.cwd, env: o.env, encoding: 'utf8', maxBuffer: o.maxBuffer ?? 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr });
      if (typeof err.code === 'number') return resolve({ code: err.code, stdout, stderr });
      if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ code: -1, stdout, stderr });
      reject(err);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(o.input);
  });
}

// Names that break naive parsing: spaces, unicode, a newline, a tab, quotes, shell metacharacters, a leading dash,
// pathspec magic and glob characters.
const HOSTILE = [
  'spaced name.txt', 'ünïcødé-文件.md', 'new\nline.txt', 'tab\tname.txt', 'quote"s\'.txt', '$(touch pwned).txt', '`touch pwned2`.txt',
  '-rf.txt', ':(top)magic.txt', '*.txt', 'semi;colon & amp.txt',
];

describe('hostile file names (-z parsing, literal pathspecs, no shell)', () => {
  it('status, diff and a subset commit handle every name literally', async () => {
    const files: Record<string, string> = {};
    for (const n of HOSTILE) files[n] = 'one\n';
    const repo = fx.initRepo(uniq('hostile'), files);
    for (const n of HOSTILE) fx.write(repo, n, 'one\ntwo\n');
    fx.write(repo, 'untracked\nnew ✓.txt', 'u\n');
    const s = service();

    const st = await s.status(repo);
    const map = byPath(st.files);
    for (const n of HOSTILE) expect(map[n], JSON.stringify(n)).toEqual({ path: n, status: 'M', staged: false, unstaged: true, additions: 1, deletions: 0 });
    expect(map['untracked\nnew ✓.txt']).toEqual({ path: 'untracked\nnew ✓.txt', status: '?', staged: false, unstaged: true, additions: 1, deletions: 0 });
    expect(st.files).toHaveLength(HOSTILE.length + 1);

    for (const n of HOSTILE) {
      const d = await s.diff(repo, n);
      expect(d.patch, JSON.stringify(n)).toMatch(/^\+two$/m);
      expect((d.patch.match(/^diff --git /gm) ?? []).length, JSON.stringify(n)).toBe(1);   // `*.txt` must not match every file
    }
    expect((await s.diff(repo, 'untracked\nnew ✓.txt')).patch).toMatch(/^\+u$/m);

    const pick = ['*.txt', '-rf.txt', 'new\nline.txt', ':(top)magic.txt', 'untracked\nnew ✓.txt'];
    const res = await s.commit(repo, 'Commit hostile names', pick);
    expect(res).toMatchObject({ ok: true });
    const committed = fx.git(repo, ['show', '--name-only', '-z', '--format=', 'HEAD']).split('\0').filter(Boolean).sort();
    expect(committed).toEqual([...pick].sort());
    const left = (await s.status(repo)).files.map((f) => f.path).sort();
    expect(left).toEqual(HOSTILE.filter((n) => !pick.includes(n)).sort());

    expect(readdirSync(repo).filter((n) => n.startsWith('pwned'))).toEqual([]);
    expect(existsSync(path.join(fx.dir, 'pwned'))).toBe(false);
  });
});

describe('status edge cases', () => {
  it('a staged rename whose content was rewritten still carries the origin deletions', async () => {
    const repo = fx.initRepo(uniq('rename-edit'), { 'old.txt': Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n' });
    fx.git(repo, ['mv', 'old.txt', 'new.txt']);
    fx.write(repo, 'new.txt', Array.from({ length: 41 }, (_, i) => `other ${i}`).join('\n') + '\n');
    const st = await service().status(repo);
    expect(st.files).toEqual([{ path: 'new.txt', oldPath: 'old.txt', status: 'R', staged: true, unstaged: true, additions: 41, deletions: 20 }]);
    expect([st.additions, st.deletions]).toEqual([41, 20]);
  });

  it('a bare repository is not a work tree: no throw anywhere', async () => {
    const src = fx.initRepo(uniq('bare-src'), { 'a.txt': 'a\n' });
    const bare = path.join(fx.dir, `${uniq('bare')}.git`);
    fx.git(fx.dir, ['clone', '-q', '--bare', src, bare]);
    const s = service();
    await expect(s.status(bare)).resolves.toMatchObject({ isRepo: false, files: [] });
    await expect(s.repoRoot(bare)).resolves.toBeNull();
    await expect(s.diff(bare, 'a.txt')).rejects.toThrow(/Not a git repository/);
    await expect(s.commit(bare, 'x')).resolves.toMatchObject({ ok: false });
    await expect(s.branches(bare)).resolves.toMatchObject({ local: ['main'] });
    await expect(s.status(path.join(src, '.git'))).resolves.toMatchObject({ isRepo: false });
  });

  it('uses GIT_OPTIONAL_LOCKS=0: status never rewrites a stale index', async () => {
    const repo = fx.initRepo(uniq('locks'), { 'a.txt': 'a\n' });
    const future = Date.now() / 1000 + 60;
    utimesSync(path.join(repo, 'a.txt'), future, future);   // stat info differs from the index: `git status` would refresh it
    const index = path.join(repo, '.git', 'index');
    const past = Date.now() / 1000 - 3600;
    utimesSync(index, past, past);
    const before = statSync(index).mtimeMs;
    await service().status(repo);
    expect(statSync(index).mtimeMs).toBe(before);
  });

  it('counts only the first 2 MB of a large untracked file and treats a NUL in the first 8 KB as binary', async () => {
    const repo = fx.initRepo(uniq('large-untracked'), { 'a.txt': 'a\n' });
    fx.write(repo, 'big.log', 'x'.repeat(99) + '\n'.repeat(1) + ('y'.repeat(99) + '\n').repeat(30_000));   // 3 MB, 100 bytes per line
    fx.write(repo, 'late-nul.dat', Buffer.concat([Buffer.from('t\n'.repeat(5000)), Buffer.from([0])]));   // NUL after 10 KB: text
    fx.write(repo, 'early-nul.dat', Buffer.concat([Buffer.from('t\n'), Buffer.from([0]), Buffer.from('t\n'.repeat(10))]));
    const files = byPath((await service().status(repo)).files);
    expect(files['big.log'].additions).toBe(20_972);   // 20 971 full 100-byte lines + a partial one inside the 2 MB window
    expect(files['late-nul.dat']).toMatchObject({ additions: 5001 });
    expect(files['late-nul.dat']).not.toHaveProperty('binary');
    expect(files['early-nul.dat']).toMatchObject({ additions: 0, binary: true });
  });
});

describe('diff edge cases', () => {
  it('never follows symlinks: an untracked link shows its target path, a path beyond a link rejects', async () => {
    const repo = fx.initRepo(uniq('diff-links'), { 'a.txt': 'a\n' });
    const outsideDir = path.join(fx.dir, uniq('outside'));
    fx.write(outsideDir, 'secret.txt', 'top secret\n');
    symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(repo, 'link.txt'));
    symlinkSync(outsideDir, path.join(repo, 'linkdir'));
    const s = service();
    const d = await s.diff(repo, 'link.txt');
    expect(d.patch).toContain('new file mode 120000');
    expect(d.patch).not.toContain('top secret');
    const beyond = await s.diff(repo, 'linkdir/secret.txt').then((r) => r.patch, (e: Error) => `rejected: ${e.message}`);
    expect(beyond).not.toContain('top secret');
  });

  it('truncates a single huge line of multi-byte text without splitting a character or exceeding the cap', async () => {
    const repo = fx.initRepo(uniq('diff-utf8'), { 'a.txt': 'a\n' });
    fx.write(repo, 'wide.txt', '€'.repeat(5000));   // 15 KB, no newline
    const d = await service({ maxPatchBytes: 1000 }).diff(repo, 'wide.txt');
    expect(d.truncated).toBe(true);
    expect(Buffer.byteLength(d.patch)).toBeLessThanOrEqual(1000);
    expect(d.patch).not.toContain(String.fromCharCode(0xfffd));
    // The first line alone is longer than the cap (raw UTF-8 names with core.quotePath=false): the cut lands inside a 3-byte character.
    fx.git(repo, ['config', 'core.quotePath', 'false']);
    const name = `${'€'.repeat(40)}.txt`;
    fx.write(repo, name, 'x\n');
    for (const cap of [100, 101, 102]) {
      const short = await service({ maxPatchBytes: cap }).diff(repo, name);
      expect(short.truncated).toBe(true);
      expect(Buffer.byteLength(short.patch), String(cap)).toBeLessThanOrEqual(cap);
      expect(short.patch, String(cap)).not.toContain(String.fromCharCode(0xfffd));
    }
  });

  it('a directory or an ignored file has an empty patch', async () => {
    const repo = fx.initRepo(uniq('diff-dir'), { '.gitignore': '*.log\n', 'src/a.txt': 'a\n' });
    fx.write(repo, 'src/a.txt', 'a\nb\n');
    fx.write(repo, 'debug.log', 'l\n');
    const s = service();
    expect((await s.diff(repo, 'src')).patch).toBe('');
    expect((await s.diff(repo, 'src/')).patch).toBe('');
    expect((await s.diff(repo, 'debug.log')).patch).toBe('');
    expect((await s.diff(repo, '.git/config')).patch).toBe('');
  });
});

describe('commit edge cases', () => {
  it('commits on an unborn branch, both everything and a subset', async () => {
    const all = fx.initRepo(uniq('unborn-all'));
    fx.write(all, 'a.txt', 'a\n');
    const r1 = await service().commit(all, 'Root commit');
    expect(r1).toMatchObject({ ok: true, summary: expect.stringMatching(/^\[main \(root-commit\) [0-9a-f]+\] Root commit$/) });

    const some = fx.initRepo(uniq('unborn-some'));
    fx.write(some, 'a.txt', 'a\n');
    fx.write(some, 'b.txt', 'b\n');
    const r2 = await service().commit(some, 'Only a', ['a.txt']);
    expect(r2).toMatchObject({ ok: true });
    expect(fx.git(some, ['show', '--name-only', '--format=', 'HEAD']).trim()).toBe('a.txt');
    expect((await service().status(some)).files).toEqual([{ path: 'b.txt', status: '?', staged: false, unstaged: true, additions: 1, deletions: 0 }]);
  });

  it('a failing hook in subset mode leaves HEAD alone; a chatty passing hook does not replace the summary', async () => {
    const repo = fx.initRepo(uniq('hooks'), { 'a.txt': 'a\n', 'b.txt': 'b\n' });
    const head = fx.git(repo, ['rev-parse', 'HEAD']).trim();
    const hook = path.join(repo, '.git', 'hooks', 'commit-msg');
    writeFileSync(hook, '#!/bin/sh\nif grep -q WIP "$1"; then echo "commit-msg: WIP is not allowed" >&2; exit 1; fi\necho "hook says hi"\n');
    chmodSync(hook, 0o755);
    fx.write(repo, 'a.txt', 'a\n1\n');
    fx.write(repo, 'b.txt', 'b\n1\n');
    const s = service();
    const bad = await s.commit(repo, 'WIP: nope', ['a.txt']);
    expect(bad).toMatchObject({ ok: false, error: expect.stringContaining('WIP is not allowed') });
    expect(fx.git(repo, ['rev-parse', 'HEAD']).trim()).toBe(head);
    const good = await s.commit(repo, 'Ready', ['a.txt']);
    expect(good).toMatchObject({ ok: true, summary: expect.stringMatching(/^\[main [0-9a-f]+\] Ready$/) });
  });

  it('Staged only commits the index as it is: a partly staged file commits its staged part and keeps the rest as an edit', async () => {
    const repo = fx.initRepo(uniq('staged-only'), { 'a.txt': 'a\n', 'b.txt': 'b\n' });
    fx.write(repo, 'a.txt', 'a\nstaged\n');
    fx.write(repo, 'n.txt', 'new\n');
    fx.git(repo, ['add', 'a.txt', 'n.txt']);
    fx.write(repo, 'a.txt', 'a\nstaged\nnot staged\n');
    fx.write(repo, 'b.txt', 'b\nnot staged\n');
    fx.write(repo, 'u.txt', 'untracked\n');
    const s = service();
    expect(await s.commit(repo, 'Staged part', undefined, { staged: true })).toMatchObject({ ok: true });
    expect(fx.git(repo, ['show', '--name-status', '--format=', 'HEAD']).trim().split('\n').sort()).toEqual(['A\tn.txt', 'M\ta.txt']);
    expect(fx.git(repo, ['show', 'HEAD:a.txt'])).toBe('a\nstaged\n');
    expect(byPath((await s.status(repo)).files)).toEqual({
      'a.txt': { path: 'a.txt', status: 'M', staged: false, unstaged: true, additions: 1, deletions: 0 },
      'b.txt': { path: 'b.txt', status: 'M', staged: false, unstaged: true, additions: 1, deletions: 0 },
      'u.txt': { path: 'u.txt', status: '?', staged: false, unstaged: true, additions: 1, deletions: 0 },
    });

    // Nothing staged: refused, whatever paths come with it (Staged only ignores them).
    const head = fx.git(repo, ['rev-parse', 'HEAD']).trim();
    expect(await s.commit(repo, 'Nothing staged', ['b.txt'], { staged: true })).toEqual({ ok: false, error: 'Nothing is staged' });
    expect(fx.git(repo, ['rev-parse', 'HEAD']).trim()).toBe(head);
  });

  it('a failed commit leaves the staging exactly as it was, for everything and for a subset', async () => {
    const repo = fx.initRepo(uniq('keep-index'), { 'a.txt': 'a\n', 'b.txt': 'b\n', 'gone.txt': 'g\n', 'skip.txt': 's\n' });
    fx.write(repo, 'a.txt', 'a\nstaged\n');
    fx.git(repo, ['add', 'a.txt']);
    fx.write(repo, 'a.txt', 'a\nstaged\nnot staged\n');
    fx.write(repo, 'b.txt', 'b\nnot staged\n');
    fx.write(repo, 'new.txt', 'untracked\n');
    fx.write(repo, 'intent.txt', 'intent to add\n');
    fx.git(repo, ['add', '-N', 'intent.txt']);
    rmSync(path.join(repo, 'gone.txt'));
    fx.git(repo, ['update-index', '--skip-worktree', 'skip.txt']);
    fx.write(repo, 'skip.txt', 's\nlocal only\n');
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho "lint failed" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const snapshot = () => [
      fx.git(repo, ['status', '--porcelain=v2', '-z', '--untracked-files=all']),
      fx.git(repo, ['ls-files', '-s']),
      fx.git(repo, ['ls-files', '-v']),   // S: skip-worktree
    ];
    const before = snapshot();
    expect(before[0]).toContain('1 MM ');
    expect(before[0]).toContain('1 .A ');
    expect(before[2]).toContain('S skip.txt');
    const head = fx.git(repo, ['rev-parse', 'HEAD']).trim();
    const s = service();

    expect(await s.commit(repo, 'Everything')).toMatchObject({ ok: false, error: expect.stringContaining('lint failed') });
    expect(snapshot()).toEqual(before);
    expect(await s.commit(repo, 'Some', ['b.txt', 'new.txt', 'gone.txt'])).toMatchObject({ ok: false, error: expect.stringContaining('lint failed') });
    expect(snapshot()).toEqual(before);
    expect(fx.git(repo, ['rev-parse', 'HEAD']).trim()).toBe(head);
    expect(existsSync(path.join(repo, '.git', 'index.lock'))).toBe(false);

    // A repository without an index yet (nothing ever staged) has none again.
    const fresh = fx.initRepo(uniq('keep-no-index'));
    fx.write(fresh, 'a.txt', 'a\n');
    writeFileSync(path.join(fresh, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n');
    chmodSync(path.join(fresh, '.git', 'hooks', 'pre-commit'), 0o755);
    expect(existsSync(path.join(fresh, '.git', 'index'))).toBe(false);
    expect(await s.commit(fresh, 'Root')).toMatchObject({ ok: false });
    expect(existsSync(path.join(fresh, '.git', 'index'))).toBe(false);
    expect((await s.status(fresh)).files).toEqual([{ path: 'a.txt', status: '?', staged: false, unstaged: true, additions: 1, deletions: 0 }]);
  });

  it("returns git's warnings with the commit (not the hints), at most six, and a note when git made up the identity", async () => {
    const name = uniq('warnings');
    const repo = fx.initRepo(name, { 'a.txt': 'a\n' });
    for (let i = 1; i <= 7; i++) fx.initRepo(`${name}/tool-${i}`, { 'x.txt': `${i}\n` });
    const res = await service().commit(repo, 'Vendor the tools');
    expect(res).toMatchObject({ ok: true });
    expect(res.warnings).toEqual([1, 2, 3, 4, 5, 6].map((i) => `adding embedded git repository: tool-${i}`).concat('…and 1 more'));

    const plain = fx.initRepo(uniq('identity'), { 'a.txt': 'a\n' });
    fx.write(plain, 'a.txt', 'a\nb\n');
    const real = recordingExec([]);
    const exec: GitExec = async (args, o) => {
      const r = await real(args, o);
      if (!args.includes('commit') || r.code !== 0) return r;
      const advice = 'Your name and email address were configured automatically based\non your username and hostname. Please check that they are accurate.\n';
      return { ...r, stdout: r.stdout.replace('\n', `\n Committer: alex <alex@example.com>\n${advice}\n`) };
    };
    const made = await service({ exec }).commit(plain, 'Implicit identity');
    expect(made).toMatchObject({ ok: true, summary: expect.stringMatching(/\] Implicit identity$/) });
    expect(made.warnings).toEqual(['Git chose the author name and email by itself (alex <alex@example.com>). Set user.name and user.email to pick them.']);
    const quiet = fx.initRepo(uniq('quiet'), { 'a.txt': 'a\n' });
    fx.write(quiet, 'a.txt', 'a\nb\n');
    const clean = await service().commit(quiet, 'No warnings');
    expect(clean.ok).toBe(true);
    expect(clean).not.toHaveProperty('warnings');
  });

  it('keeps the message byte for byte: CRLF-free multi-line text, a leading dash, unicode and trailing blank lines', async () => {
    const repo = fx.initRepo(uniq('message'), { 'a.txt': 'a\n' });
    fx.write(repo, 'a.txt', 'a\nb\n');
    const message = "-n --amend 'quoted' \"double\" ✓\n\n- bullet `code` $(whoami)\n\ttabbed";
    expect(await service().commit(repo, message)).toMatchObject({ ok: true });
    expect(fx.git(repo, ['log', '-1', '--format=%B']).replace(/\n+$/, '')).toBe(message);
    expect(fx.git(repo, ['rev-list', '--count', 'HEAD']).trim()).toBe('2');   // not amended
  });

  it('a subset may include files staged as new (or renamed) and then deleted from the working tree', async () => {
    const repo = fx.initRepo(uniq('added-deleted'), { 'a.txt': 'a\n', 'b.txt': 'b\n', 'old.txt': 'o\n' });
    fx.write(repo, 'ad.txt', 'x\n');
    fx.git(repo, ['add', 'ad.txt']);
    rmSync(path.join(repo, 'ad.txt'));
    fx.git(repo, ['mv', 'old.txt', 'moved.txt']);
    rmSync(path.join(repo, 'moved.txt'));
    fx.write(repo, 'a.txt', 'a\n2\n');
    fx.write(repo, 'b.txt', 'b\n2\n');
    const s = service();
    const files = byPath((await s.status(repo)).files);
    expect(files['ad.txt']).toMatchObject({ status: 'A', staged: true });
    expect(files['moved.txt']).toMatchObject({ status: 'R', oldPath: 'old.txt' });

    const res = await s.commit(repo, 'Selected', ['ad.txt', 'moved.txt', 'a.txt']);
    expect(res).toMatchObject({ ok: true });
    expect(fx.git(repo, ['show', '--name-status', '--format=', 'HEAD']).trim().split('\n').sort()).toEqual(['D\told.txt', 'M\ta.txt']);
    expect((await s.status(repo)).files).toEqual([{ path: 'b.txt', status: 'M', staged: false, unstaged: true, additions: 1, deletions: 0 }]);

    // Only such entries selected: nothing is left to commit.
    fx.write(repo, 'ghost.txt', 'g\n');
    fx.git(repo, ['add', 'ghost.txt']);
    rmSync(path.join(repo, 'ghost.txt'));
    const head = fx.git(repo, ['rev-parse', 'HEAD']).trim();
    expect(await s.commit(repo, 'Ghost only', ['ghost.txt'])).toMatchObject({ ok: false });
    expect(fx.git(repo, ['rev-parse', 'HEAD']).trim()).toBe(head);
  });

  it('an empty selection commits nothing', async () => {
    const repo = fx.initRepo(uniq('empty-sel'), { 'a.txt': 'a\n' });
    fx.write(repo, 'a.txt', 'a\nb\n');
    expect(await service().commit(repo, 'nothing', [])).toMatchObject({ ok: false });
    expect(fx.git(repo, ['rev-list', '--count', 'HEAD']).trim()).toBe('1');
  });

  it('never runs push, fetch, pull or remote-touching commands', async () => {
    const origin = fx.initRepo(uniq('np-origin'), { 'a.txt': 'a\n' });
    const repo = path.join(fx.dir, uniq('np-clone'));
    const calls: string[][] = [];
    const s = service({ exec: recordingExec(calls) });
    const parent = path.join(fx.dir, uniq('np-parent'));
    const cloned = await s.clone(origin, parent);
    fx.git(fx.dir, ['clone', '-q', origin, repo]);
    fx.write(repo, 'a.txt', 'a\nb\n');
    await s.status(repo);
    await s.diff(repo, 'a.txt');
    expect((await s.commit(repo, 'local')).ok).toBe(true);
    await s.branches(repo);
    await s.lastCommit(repo);
    await s.listFiles(repo);
    const wt = await s.addWorktree({ repo, branch: 'session/np', root: path.join(fx.dir, uniq('np-wt')) });
    await s.listWorktrees(repo);
    await s.removeWorktree(repo, wt.path);
    expect(cloned).toBe(path.join(parent, path.basename(origin)));
    const verbs = calls.map((a) => a.find((x) => !x.startsWith('-') && !/^[a-z.]+=/.test(x)));
    for (const forbidden of ['push', 'fetch', 'pull', 'remote', 'ls-remote', 'submodule']) expect(verbs).not.toContain(forbidden);
    for (const a of calls) expect(a.join(' ')).not.toMatch(/--exec|--upload-pack|--receive-pack|core\.sshCommand/);
  });
});

describe('branches', () => {
  it('are sorted by name whatever branch.sort says', async () => {
    const repo = fx.initRepo(uniq('sorted'), { 'a.txt': 'a\n' });
    for (const b of ['zeta', 'alpha', 'feat/mid']) fx.git(repo, ['branch', b]);
    fx.git(repo, ['config', 'branch.sort', '-refname']);
    expect(await service().branches(repo)).toEqual({ current: 'main', local: ['alpha', 'feat/mid', 'main', 'zeta'] });
  });
});

describe('worktree edge cases', () => {
  it('branch names that slug to the same directory get distinct dirs; a modified tracked file blocks removal', async () => {
    const repo = fx.initRepo(uniq('slug'), { 'a.txt': 'a\n' });
    const root = path.join(fx.dir, uniq('wt-root'));
    const s = service();
    const a = await s.addWorktree({ repo, branch: 'feat/x', root });
    const b = await s.addWorktree({ repo, branch: 'feat-x', root });
    expect(path.basename(a.path)).toBe('feat-x');
    expect(path.basename(b.path)).toBe('feat-x-2');
    expect(fx.git(b.path, ['branch', '--show-current']).trim()).toBe('feat-x');

    fx.write(a.path, 'a.txt', 'changed\n');
    await expect(s.removeWorktree(repo, a.path)).rejects.toThrow(/modified|untracked/);
    expect(existsSync(path.join(a.path, 'a.txt'))).toBe(true);
    await expect(s.removeWorktree(repo, repo)).rejects.toThrow();   // the main working tree is never removed
    expect(existsSync(path.join(repo, 'a.txt'))).toBe(true);
  });

  it('concurrent adds whose branch names share a slug both succeed in distinct directories', async () => {
    const repo = fx.initRepo(uniq('slug-race'), { 'a.txt': 'a\n' });
    const root = path.join(fx.dir, uniq('wt-root'));
    const s = service();
    const [a, b, c] = await Promise.all([
      s.addWorktree({ repo, branch: 'feat/y', root }),
      s.addWorktree({ repo, branch: 'feat-y', root }),
      s.addWorktree({ repo, branch: 'feat/y-z', root }),
    ]);
    expect(new Set([a.path, b.path, c.path]).size).toBe(3);
    expect([a, b, c].map((w) => path.basename(w.path)).sort()).toEqual(['feat-y', 'feat-y-2', 'feat-y-z']);
  });

  it('a directory that appears between the check and `worktree add` leaves no orphan branch and moves to the next suffix', async () => {
    const repo = fx.initRepo(uniq('dir-race'), { 'a.txt': 'a\n' });
    const root = path.join(fx.dir, uniq('wt-root'));
    const calls: string[][] = [];
    const real = recordingExec(calls);
    let raced = false;
    const exec: GitExec = async (args, o) => {
      if (!raced && args[0] === 'worktree' && args[1] === 'add') {
        raced = true;
        fx.write(args[args.length - 2], 'someone-else.txt', 'x\n');   // another process takes the directory
      }
      return real(args, o);
    };
    const wt = await service({ exec }).addWorktree({ repo, branch: 'session/race', root });
    expect(path.basename(wt.path)).toBe('session-race-2');
    expect(fx.git(wt.path, ['branch', '--show-current']).trim()).toBe('session/race');

    // Every candidate directory keeps being taken: it gives up after a few attempts, the error surfaces, no branch is left.
    const failing: GitExec = async (args, o) => {
      if (args[0] === 'worktree' && args[1] === 'add') fx.write(args[args.length - 2], 'blocker.txt', 'x\n');
      return real(args, o);
    };
    const s = service({ exec: failing });
    await expect(s.addWorktree({ repo, branch: 'session/always-blocked', root })).rejects.toThrow(/already exists/);
    expect(fx.git(repo, ['branch', '--list', 'session/always-blocked']).trim()).toBe('');
  });

  it('creates from a detached HEAD (base = short sha)', async () => {
    const repo = fx.initRepo(uniq('detached-wt'), { 'a.txt': 'a\n' });
    fx.git(repo, ['checkout', '-q', '--detach']);
    const wt = await service().addWorktree({ repo, branch: 'session/from-detached', root: path.join(fx.dir, uniq('wt-root')) });
    expect(wt.baseBranch).toBe(fx.git(repo, ['rev-parse', '--short', 'HEAD']).trim());
  });
});

describe('watch lifecycle', () => {
  it('dispose before the root resolves never opens a watcher; a late callback after dispose never emits', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const exec: GitExec = async () => { await gate; return { code: 0, stdout: '/Users/alex/Projects/harbor\n/Users/alex/Projects/harbor/.git\n', stderr: '' }; };
    const opened: string[] = [];
    const s = service({ exec, watch: (dir) => { opened.push(dir); return () => {}; } });
    s.watch('/Users/alex/Projects/harbor');
    s.dispose();
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(opened).toEqual([]);

    const repo = fx.initRepo(uniq('late'), { 'a.txt': 'a\n' });
    let cb: ((rel: string) => void) | undefined;
    let closed = 0;
    const s2 = service({ watchDebounceMs: 10, watch: (_dir, onChange) => { cb = onChange; return () => { closed++; }; } });
    const events: string[] = [];
    s2.on('changed', (c: string) => events.push(c));
    s2.watch(repo);
    await vi.waitFor(() => expect(cb).toBeDefined());
    cb!('a.txt');
    s2.dispose();
    cb!('a.txt');
    await new Promise((r) => setTimeout(r, 50));
    expect(events).toEqual([]);
    expect(closed).toBe(1);
  });

  it('a closer that throws does not stop the others from closing', async () => {
    const repo = fx.initRepo(uniq('throwing-closer'), { 'a.txt': 'a\n' });
    const wtRoot = path.join(fx.dir, uniq('wt-root'));
    const git = service();
    const wt = await git.addWorktree({ repo, branch: 'session/closers', root: wtRoot });
    const closed: string[] = [];
    const opened: string[] = [];
    const s = service({ watch: (dir) => { opened.push(dir); return () => { closed.push(dir); if (closed.length === 1) throw new Error('boom'); }; } });
    s.watch(wt.path);
    await vi.waitFor(() => expect(opened).toHaveLength(3));   // the worktree, its git dir, the main repository's refs
    s.unwatch(wt.path);
    expect(closed).toHaveLength(3);
  });

  it('real fs.watch: no events after unwatch', async () => {
    const repo = fx.initRepo(uniq('real-unwatch'), { 'a.txt': 'a\n' });
    mkdirSync(path.join(repo, 'src'));
    const s = service({ watchDebounceMs: 30 });
    const events: string[] = [];
    s.on('changed', (c: string) => events.push(c));
    s.watch(repo);
    let n = 0;
    await vi.waitFor(() => { writeFileSync(path.join(repo, 'src', 'x.txt'), String(n++)); expect(events.length).toBeGreaterThan(0); }, { timeout: 8000, interval: 200 });
    s.unwatch(repo);
    await new Promise((r) => setTimeout(r, 100));
    const count = events.length;
    for (let i = 0; i < 5; i++) writeFileSync(path.join(repo, 'src', `y${i}.txt`), 'y');
    await new Promise((r) => setTimeout(r, 400));
    expect(events.length).toBe(count);
  });
});
