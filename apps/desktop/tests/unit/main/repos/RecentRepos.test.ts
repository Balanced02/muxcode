// RecentRepos (ARCHITECTURE §5.13): depth-limited discovery under temp roots, activity ordering, limit, cache, discover(), realpaths.
import { mkdirSync, realpathSync, symlinkSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitService } from '../../../../src/main/git/GitService';
import { RecentRepos } from '../../../../src/main/repos/RecentRepos';
import { makeGitFixture, type GitFixture } from '../git/gitFixture';

let fx: GitFixture;
let git: GitService;
let root: string;
let second: string;
const DAY = 86_400;
const T0 = Date.parse('2026-09-01T09:00:00Z') / 1000;

/** Sets the activity time (HEAD + index mtime) of a repo's git dir. */
function touch(gitDir: string, secondsAfterT0: number) {
  const t = T0 + secondsAfterT0;
  utimesSync(path.join(gitDir, 'HEAD'), t, t);
  try { utimesSync(path.join(gitDir, 'index'), t, t); } catch { /* no index yet */ }
}

beforeAll(() => {
  fx = makeGitFixture('muxcode-repos-');
  git = new GitService({ baseEnv: fx.baseEnv });
  root = path.join(fx.dir, 'Projects');
  second = path.join(fx.dir, 'code');

  const commit = (repo: string, subject: string) => {
    fx.write(repo, 'README.md', `${subject}\n`);
    fx.git(repo, ['add', '-A']);
    fx.git(repo, ['commit', '-q', '-m', subject]);
  };
  const harbor = fx.initRepo('Projects/harbor'); commit(harbor, 'Add availability sync');
  const tempo = fx.initRepo('Projects/clients/tempo'); commit(tempo, 'Tempo: weekly report');
  fx.git(tempo, ['checkout', '-q', '-b', 'feat/routines']);
  const lumen = fx.initRepo('Projects/clients/acme/lumen-studio'); commit(lumen, 'Lumen: palette');
  const deep = fx.initRepo('Projects/a/b/c/too-deep'); commit(deep, 'too deep');
  const inNodeModules = fx.initRepo('Projects/tools/node_modules/pkg'); commit(inNodeModules, 'dependency');
  const hidden = fx.initRepo('Projects/.cache/hidden-repo'); commit(hidden, 'hidden');
  const library = fx.initRepo('Projects/Library/cached'); commit(library, 'library');
  const inner = fx.initRepo('Projects/harbor/packages/inner'); commit(inner, 'inner repo');
  const nimbusWt = path.join(root, 'nimbus-api');
  fx.git(harbor, ['worktree', 'add', '-q', '-b', 'session/nimbus', nimbusWt]);   // `.git` file pointing into harbor/.git/worktrees
  const outsideRepo = fx.initRepo('elsewhere/linked-target'); commit(outsideRepo, 'linked');
  symlinkSync(path.join(fx.dir, 'elsewhere'), path.join(root, 'linked'));
  mkdirSync(path.join(root, 'broken', '.git'), { recursive: true });                // not a valid repo: listed without git data
  mkdirSync(path.join(root, 'empty-folder', 'nested'), { recursive: true });

  const other = fx.initRepo('code/nimbus-cli'); commit(other, 'CLI init');

  touch(path.join(harbor, '.git'), 5 * DAY);
  touch(path.join(tempo, '.git'), 4 * DAY);
  touch(path.join(lumen, '.git'), 3 * DAY);
  touch(path.join(harbor, '.git', 'worktrees', 'nimbus-api'), 2 * DAY);
  touch(path.join(other, '.git'), 1 * DAY);
  const brokenTime = T0 - 30 * DAY;
  utimesSync(path.join(root, 'broken', '.git'), brokenTime, brokenTime);
  for (const r of [deep, inNodeModules, hidden, library, inner, outsideRepo]) touch(path.join(r, '.git'), 10 * DAY);   // newest, but must not be found
});

afterAll(() => {
  git.dispose();
  fx.cleanup();
});

describe('RecentRepos.list', () => {
  it('finds repos to depth 3, skipping node_modules, Library, dot-dirs, symlinks and repos inside repos; newest activity first', async () => {
    const repos = await new RecentRepos({ roots: () => [root], git }).list();
    expect(repos.map((r) => path.relative(root, r.path))).toEqual(['harbor', 'clients/tempo', 'clients/acme/lumen-studio', 'nimbus-api', 'broken']);
    expect(repos[0]).toEqual({
      path: path.join(root, 'harbor'), name: 'harbor', branch: 'main', lastCommitSubject: 'Add availability sync', lastCommitAt: expect.any(Number),
    });
    expect(repos[1]).toMatchObject({ name: 'tempo', branch: 'feat/routines', lastCommitSubject: 'Tempo: weekly report' });
    expect(repos[3]).toMatchObject({ name: 'nimbus-api', branch: 'session/nimbus', lastCommitSubject: 'Add availability sync' });
    expect(repos[4]).toEqual({ path: path.join(root, 'broken'), name: 'broken' });
    expect(Math.abs((repos[0].lastCommitAt ?? 0) - Date.now())).toBeLessThan(10 * 60_000);
  });

  it('honours maxDepth and limit', async () => {
    const shallow = await new RecentRepos({ roots: () => [root], git, maxDepth: 1 }).list();
    expect(shallow.map((r) => r.name)).toEqual(['harbor', 'nimbus-api', 'broken']);
    const deeper = await new RecentRepos({ roots: () => [root], git, maxDepth: 4 }).list();
    expect(deeper.map((r) => r.name)).toContain('too-deep');
    const top2 = await new RecentRepos({ roots: () => [root], git, limit: 2 }).list();
    expect(top2.map((r) => r.name)).toEqual(['harbor', 'tempo']);
  });

  it('a root that is itself a repository is listed and not descended into', async () => {
    const repos = await new RecentRepos({ roots: () => [path.join(root, 'harbor')], git }).list();
    expect(repos.map((r) => r.name)).toEqual(['harbor']);
  });

  it('merges several roots, ignores missing and relative roots, and dedupes overlapping ones', async () => {
    const repos = await new RecentRepos({ roots: () => [path.join(fx.dir, 'missing'), 'relative/Projects', root, second, path.join(root, 'clients')], git }).list();
    expect(repos.map((r) => r.name)).toEqual(['harbor', 'tempo', 'lumen-studio', 'nimbus-api', 'nimbus-cli', 'broken']);
  });

  it('caches for ttlMs unless refresh is requested', async () => {
    let now = 1_000_000;
    const extraRoot = path.join(fx.dir, 'cache-root');
    const first = fx.initRepo('cache-root/first');
    const recent = new RecentRepos({ roots: () => [extraRoot], git, ttlMs: 60_000, now: () => now });
    expect((await recent.list()).map((r) => r.name)).toEqual(['first']);
    expect((await recent.list())[0]).toEqual({ path: first, name: 'first', branch: 'main' });   // no commits: no subject

    fx.initRepo('cache-root/second');
    expect((await recent.list()).map((r) => r.name)).toEqual(['first']);
    now += 30_000;
    expect((await recent.list()).map((r) => r.name)).toEqual(['first']);
    expect((await recent.list({ refresh: true })).map((r) => r.name).sort()).toEqual(['first', 'second']);

    fx.initRepo('cache-root/third');
    now += 60_001;
    expect((await recent.list()).map((r) => r.name).sort()).toEqual(['first', 'second', 'third']);
  });

  // projects.add stores realpaths: a repo under a symlinked projects folder (or macOS /var → /private/var) must list under the same
  // path, or the routine dialog's "On this Mac" and Home's Recent projects take a project for a folder that isn't one yet.
  it('lists realpaths: a symlinked root names its repos by their real location, and deduping sees through the link', async () => {
    const real = path.join(fx.dir, 'real-projects');
    fx.initRepo('real-projects/orbit', { 'o.txt': 'o\n' });
    const linked = path.join(fx.dir, 'linked-projects');
    symlinkSync(real, linked);
    const orbit = path.join(realpathSync(real), 'orbit');

    const viaLink = await new RecentRepos({ roots: () => [`${linked}/`], git }).list();
    expect(viaLink).toEqual([expect.objectContaining({ path: orbit, name: 'orbit', branch: 'main' })]);
    const both = await new RecentRepos({ roots: () => [linked, real], git }).list();
    expect(both.map((r) => r.path)).toEqual([orbit]);
    // discover() still reports the root as configured, not its realpath (it becomes settings.reposRoots).
    expect((await new RecentRepos({ roots: () => [linked], git }).discover()).reposRoot).toBe(linked);
  });

  it('shares one scan between concurrent callers', async () => {
    const recent = new RecentRepos({ roots: () => [second], git });
    const [a, b] = await Promise.all([recent.list(), recent.discover()]);
    expect(a).toBe(b.repos);
  });
});

describe('RecentRepos.discover', () => {
  it('returns the list plus the root holding the most repos', async () => {
    const result = await new RecentRepos({ roots: () => [second, root], git }).discover();
    expect(result.reposRoot).toBe(root);
    expect(result.repos.map((r) => r.name)).toEqual(['harbor', 'tempo', 'lumen-studio', 'nimbus-api', 'nimbus-cli', 'broken']);
  });

  it('has no reposRoot when nothing is found', async () => {
    const empty = path.join(fx.dir, 'empty-root');
    mkdirSync(empty, { recursive: true });
    expect(await new RecentRepos({ roots: () => [empty, path.join(fx.dir, 'nope')], git }).discover()).toEqual({ repos: [] });
    expect(await new RecentRepos({ roots: () => [], git }).discover()).toEqual({ repos: [] });
  });
});
