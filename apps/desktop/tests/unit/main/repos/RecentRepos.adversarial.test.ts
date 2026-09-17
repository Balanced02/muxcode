// Adversarial RecentRepos tests (ARCHITECTURE §5.13): bare repositories, unreadable dirs, odd roots, a `.git` symlink,
// roots changing between calls (also mid-scan), and the scan time budget.
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitService } from '../../../../src/main/git/GitService';
import { RecentRepos } from '../../../../src/main/repos/RecentRepos';
import { makeGitFixture, type GitFixture } from '../git/gitFixture';

let fx: GitFixture;
let git: GitService;
let root: string;
let locked: string;

beforeAll(() => {
  fx = makeGitFixture('muxcode-repos-adv-');
  git = new GitService({ baseEnv: fx.baseEnv });
  root = path.join(fx.dir, 'Projects');
  const harbor = fx.initRepo('Projects/harbor', { 'a.txt': 'a\n' });
  // A bare repository: listed nowhere, and its objects/refs tree is not walked (a repo planted inside it stays unseen).
  fx.git(fx.dir, ['clone', '-q', '--bare', harbor, path.join(root, 'archive.git')]);
  fx.initRepo('Projects/archive.git/info/planted', { 'p.txt': 'p\n' });
  // `.git` as a symlink to another repo's git dir is not followed.
  mkdirSync(path.join(root, 'fake-link'), { recursive: true });
  symlinkSync(path.join(harbor, '.git'), path.join(root, 'fake-link', '.git'));
  // An unreadable directory is skipped without failing the scan.
  locked = path.join(root, 'locked');
  fx.initRepo('Projects/locked/secret-repo', { 's.txt': 's\n' });
  chmodSync(locked, 0o000);
  writeFileSync(path.join(fx.dir, 'not-a-dir'), 'x');
  fx.initRepo('Other/tempo', { 't.txt': 't\n' });
});

afterAll(() => {
  try { chmodSync(locked, 0o755); } catch { /* already gone */ }
  git.dispose();
  fx.cleanup();
});

describe('RecentRepos adversarial', () => {
  it('skips bare repositories, symlinked .git entries and unreadable dirs; a file root is ignored', async () => {
    const repos = await new RecentRepos({ roots: () => [root, path.join(fx.dir, 'not-a-dir')], git }).list();
    expect(repos.map((r) => r.name)).toEqual(['harbor']);
  });

  it('dedupes the same root spelled with a trailing slash', async () => {
    const repos = await new RecentRepos({ roots: () => [root, `${root}/`], git }).list();
    expect(repos.map((r) => r.path)).toEqual([path.join(root, 'harbor')]);
  });

  it('drops the cache when roots() changes, including while a scan for the old roots is running', async () => {
    let roots = [root];
    const recent = new RecentRepos({ roots: () => roots, git, ttlMs: 60_000 });
    const pendingOld = recent.list();
    roots = [path.join(fx.dir, 'Other')];
    const fresh = await recent.list();
    expect(fresh.map((r) => r.name)).toEqual(['tempo']);
    expect((await pendingOld).map((r) => r.name)).toEqual(['harbor']);
    expect((await recent.list()).map((r) => r.name)).toEqual(['tempo']);
    roots = [root];
    expect((await recent.list()).map((r) => r.name)).toEqual(['harbor']);
  });

  it('stops walking when the scan time budget is spent (slow disks), returning what it found', async () => {
    const wide = path.join(fx.dir, 'Wide');
    for (let i = 0; i < 40; i++) mkdirSync(path.join(wide, `group-${String(i).padStart(2, '0')}`, 'inner'), { recursive: true });
    fx.initRepo('Wide/aaa-first', { 'a.txt': 'a\n' });
    fx.initRepo('Wide/group-39/inner/late', { 'l.txt': 'l\n' });
    let clock = 0;
    const recent = new RecentRepos({ roots: () => [wide], git, now: () => (clock += 1_000) });
    const started = Date.now();
    const repos = await recent.list();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(repos.map((r) => r.name)).toContain('aaa-first');
    expect(repos.map((r) => r.name)).not.toContain('late');
  });
});
