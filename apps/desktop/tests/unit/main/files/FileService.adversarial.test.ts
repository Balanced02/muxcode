// Adversarial FileService tests (ARCHITECTURE §5.12): prototype-named files, symlink size leaks, FIFOs, symlink loops,
// hostile names, the default 1 MB cap, stale listings after a watched change, and gitignore sources beyond .gitignore.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileService, languageForPath, resolveInside } from '../../../../src/main/files/FileService';
import { GitService } from '../../../../src/main/git/GitService';
import { makeGitFixture, type GitFixture } from '../git/gitFixture';

let fx: GitFixture;
let git: GitService;

beforeAll(() => {
  fx = makeGitFixture('muxcode-files-adv-');
  git = new GitService({ baseEnv: fx.baseEnv });
});

afterAll(() => {
  git.dispose();
  fx.cleanup();
});

describe('languageForPath with Object.prototype names', () => {
  it('returns undefined (never a function or object) for constructor, __proto__, toString, hasOwnProperty', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'src/constructor', 'lib/__proto__']) {
      expect(languageForPath(name), name).toBeUndefined();
    }
  });

  it('a preview of such a file is structured-cloneable (it crosses IPC)', async () => {
    // Object.fromEntries: a `__proto__` key in an object literal would set the prototype instead of adding a file.
    const repo = fx.initRepo('proto', Object.fromEntries([['constructor', 'x\n'], ['__proto__', 'y\n'], ['toString', 'z\n']]));
    const fs = new FileService({ git });
    for (const name of ['constructor', '__proto__', 'toString']) {
      const preview = await fs.read(repo, name);
      expect(preview).toEqual({ path: name, content: expect.any(String), truncated: false, binary: false, size: 2 });
      expect(() => structuredClone(preview)).not.toThrow();
    }
  });
});

describe('symlinks and special files', () => {
  let repo: string;
  let outside: string;
  beforeAll(() => {
    repo = fx.initRepo('links', { 'a.txt': 'a\n' });
    outside = path.join(fx.dir, 'links-outside');
    fx.write(outside, 'big-secret.bin', 'x'.repeat(12_345));
    symlinkSync(path.join(outside, 'big-secret.bin'), path.join(repo, 'escape.bin'));
    symlinkSync('loop-b', path.join(repo, 'loop-a'));
    symlinkSync('loop-a', path.join(repo, 'loop-b'));
    execFileSync('mkfifo', [path.join(repo, 'pipe')]);
  });

  it('never reports the size of a symlink target (inside or outside)', async () => {
    const fs = new FileService({ git });
    const entries = await fs.list(repo);
    const escape = entries.find((e) => e.name === 'escape.bin');
    expect(escape).toEqual({ path: 'escape.bin', name: 'escape.bin', type: 'file' });
    expect(entries.find((e) => e.name === 'a.txt')).toEqual({ path: 'a.txt', name: 'a.txt', type: 'file', size: 2 });

    const plain = path.join(fx.dir, 'links-plain');
    fx.write(plain, 'real.txt', 'r\n');
    symlinkSync(path.join(outside, 'big-secret.bin'), path.join(plain, 'escape.bin'));
    const walked = await fs.list(plain);
    expect(walked.find((e) => e.name === 'escape.bin')).toEqual({ path: 'escape.bin', name: 'escape.bin', type: 'file' });
  });

  it('rejects symlink loops and FIFOs without hanging', async () => {
    const fs = new FileService({ git });
    await expect(fs.read(repo, 'loop-a')).rejects.toThrow();
    await expect(fs.read(repo, 'pipe')).rejects.toThrow(/Not a file/);
    await expect(fs.list(repo, 'loop-a')).rejects.toThrow();
    const names = (await fs.list(repo)).map((e) => e.name);
    expect(names).toContain('a.txt');
  });

  it('rejects NUL bytes, hidden .. segments and absolute paths outside, for list, read and resolveInside', async () => {
    const fs = new FileService({ git });
    for (const bad of ['a.txt\0', 'x/../../links-outside/big-secret.bin', '..', path.join(outside, 'big-secret.bin'), '/etc']) {
      await expect(fs.read(repo, bad), JSON.stringify(bad)).rejects.toThrow();
      await expect(fs.list(repo, bad), JSON.stringify(bad)).rejects.toThrow();
    }
    await expect(resolveInside(repo, 'a.txt\0')).rejects.toThrow(/Invalid path/);
    await expect(resolveInside(repo, '')).resolves.toBe(repo);
  });

  it('a cwd reached through a symlink still contains its own files and rejects escapes', async () => {
    const alias = path.join(fx.dir, 'links-alias');
    symlinkSync(repo, alias);
    const fs = new FileService({ git });
    expect((await fs.read(alias, 'a.txt')).content).toBe('a\n');
    await expect(fs.read(alias, 'escape.bin')).rejects.toThrow(/outside the project/);
    await expect(fs.read(alias, '../links-outside/big-secret.bin')).rejects.toThrow(/outside the project/);
  });
});

describe('submodules and linked worktrees', () => {
  it('lists a submodule from disk without its `.git` file; a plain folder holding a `.git` file hides it too', async () => {
    const lib = fx.initRepo('sub-lib', { 'l.ts': 'l\n' });
    const app = fx.initRepo('sub-app', { 'a.ts': 'a\n' });
    fx.git(app, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'vendor/lib']);
    fx.git(app, ['commit', '-qm', 'Add submodule']);
    const fs = new FileService({ git });
    expect((await fs.list(app, 'vendor')).map((e) => `${e.type}:${e.path}`)).toEqual(['dir:vendor/lib']);
    expect((await fs.list(app, 'vendor/lib')).map((e) => e.path)).toEqual(['vendor/lib/l.ts']);

    const plain = path.join(fx.dir, 'gitfile-plain');
    fx.write(plain, '.git', 'gitdir: /Users/alex/elsewhere/.git/worktrees/x\n');
    fx.write(plain, 'readme.txt', 'r\n');
    expect((await fs.list(plain)).map((e) => e.name)).toEqual(['readme.txt']);
    expect((await fs.search(plain, 'git')).map((e) => e.path)).toEqual([]);
  });
});

describe('read cap', () => {
  it('defaults to 1 MB', async () => {
    const dir = path.join(fx.dir, 'cap');
    fx.write(dir, 'big.txt', 'a'.repeat(1_048_576 + 500_000));
    const preview = await new FileService({ git }).read(dir, 'big.txt');
    expect(preview).toMatchObject({ truncated: true, binary: false, size: 1_548_576 });
    expect(preview.content.length).toBe(1_048_576);
  });
});

describe('hostile names in a repository', () => {
  it('lists, reads and searches names with newlines, tabs and unicode', async () => {
    const names = ['new\nline.txt', 'tab\tname.md', 'ünïcødé-文件.ts', 'sub dir/inner name.txt'];
    const files: Record<string, string> = {};
    for (const n of names) files[n] = 'content\n';
    const repo = fx.initRepo('hostile-files', files);
    const fs = new FileService({ git });
    expect((await fs.list(repo)).map((e) => `${e.type}:${e.path}`)).toEqual([
      'dir:sub dir', 'file:new\nline.txt', 'file:tab\tname.md', 'file:ünïcødé-文件.ts',
    ]);
    expect((await fs.list(repo, 'sub dir')).map((e) => e.path)).toEqual(['sub dir/inner name.txt']);
    expect((await fs.read(repo, 'new\nline.txt')).content).toBe('content\n');
    expect((await fs.search(repo, '文件')).map((e) => e.path)).toEqual(['ünïcødé-文件.ts']);
  });
});

describe('gitignore sources', () => {
  it('honours nested .gitignore, negation, .git/info/exclude and core.excludesFile; tracked-but-ignored files stay', async () => {
    const repo = fx.initRepo('ignores', { 'keep.log': 'tracked even though *.log is ignored later\n', 'src/app.ts': 'a\n' });
    fx.write(repo, '.gitignore', '*.log\n!important.log\n');
    fx.write(repo, 'src/.gitignore', 'generated/\n');
    fx.write(repo, 'src/generated/out.ts', 'g\n');
    fx.write(repo, 'debug.log', 'd\n');
    fx.write(repo, 'important.log', 'i\n');
    fx.write(repo, '.git/info/exclude', 'local-only.txt\n');
    fx.write(repo, 'local-only.txt', 'l\n');
    const globalIgnore = path.join(fx.home, 'global-ignore');
    writeFileSync(globalIgnore, '*.swp\n');
    const baseEnv = () => ({ ...fx.baseEnv(), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.excludesFile', GIT_CONFIG_VALUE_0: globalIgnore });
    const g = new GitService({ baseEnv });
    fx.write(repo, 'notes.swp', 's\n');
    const fs = new FileService({ git: g });
    // Everything on disk is listed; what git ignores is marked, and every source of ignore rules decides that mark. A tracked file
    // matching a pattern (keep.log) is not ignored — git tracks it — and a negated one (important.log) is not either.
    const tagged = (es: { path: string; ignored?: boolean }[]) => es.map((e) => (e.ignored ? `${e.path} (ignored)` : e.path));
    expect(tagged(await fs.list(repo))).toEqual([
      'src', '.gitignore', 'debug.log (ignored)', 'important.log', 'keep.log', 'local-only.txt (ignored)', 'notes.swp (ignored)',
    ]);
    expect(tagged(await fs.list(repo, 'src'))).toEqual(['src/generated (ignored)', 'src/.gitignore', 'src/app.ts']);
    // Inside an ignored folder, everything is ignored too: `--directory` reports the folder, never its contents one by one.
    expect(tagged(await fs.list(repo, 'src/generated'))).toEqual(['src/generated/out.ts (ignored)']);
    const all = (await fs.search(repo, 'o', 100)).map((e) => e.path);
    expect(all).not.toContain('src/generated/out.ts');
    expect(all).not.toContain('local-only.txt');
    g.dispose();
  });
});

describe('listing freshness', () => {
  it('a git change event drops the cached ls-files result so the next list sees new and deleted files', async () => {
    const repo = fx.initRepo('fresh', { 'a.txt': 'a\n' });
    const fs = new FileService({ git });
    expect((await fs.list(repo)).map((e) => e.name)).toEqual(['a.txt']);
    fx.write(repo, 'b.txt', 'b\n');
    git.emit('changed', repo);
    expect((await fs.list(repo)).map((e) => e.name)).toEqual(['a.txt', 'b.txt']);
    expect((await fs.search(repo, 'b.txt')).map((e) => e.path)).toEqual(['b.txt']);
    rmSync(path.join(repo, 'b.txt'));
    git.emit('changed', repo);
    expect((await fs.list(repo)).map((e) => e.name)).toEqual(['a.txt']);
  });

  it('many FileServices on one GitService do not pile up listeners', () => {
    const shared = new GitService({ baseEnv: fx.baseEnv });
    for (let i = 0; i < 30; i++) new FileService({ git: shared });
    expect(shared.listenerCount('changed')).toBeLessThanOrEqual(1);
    shared.dispose();
  });
});

describe('search in plain folders', () => {
  it('does not follow symlinked directories (no loops, no escapes) and respects limit', async () => {
    const plain = path.join(fx.dir, 'plain-search');
    fx.write(plain, 'src/alpha.ts', 'a\n');
    fx.write(plain, 'src/beta.ts', 'b\n');
    mkdirSync(path.join(plain, 'deep'), { recursive: true });
    symlinkSync(plain, path.join(plain, 'deep', 'self'));
    const outsideDir = path.join(fx.dir, 'plain-search-outside');
    fx.write(outsideDir, 'alpha-secret.ts', 's\n');
    symlinkSync(outsideDir, path.join(plain, 'out'));
    const fs = new FileService({ git });
    expect((await fs.search(plain, 'alpha')).map((e) => e.path)).toEqual(['src/alpha.ts']);
    expect(await fs.search(plain, 'ts', 1)).toHaveLength(1);
    expect(await fs.search(plain, 'ts', 0)).toEqual([]);
  });
});
