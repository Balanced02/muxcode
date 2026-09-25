// FileService (ARCHITECTURE §5.12): containment, git-aware listing, preview and fuzzy search, on temp directories.
import { mkdirSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FileService, WALK_SKIP_DIRS, fuzzyScore, languageForPath, resolveInside } from '../../../../src/main/files/FileService';
import { GitService } from '../../../../src/main/git/GitService';
import { makeGitFixture, type GitFixture } from '../git/gitFixture';

let fx: GitFixture;
let git: GitService;
let repo: string;       // Harbor: a git repository with ignored files
let plain: string;      // a plain folder outside any repository
let outside: string;    // a sibling folder that must never be readable

beforeAll(() => {
  fx = makeGitFixture('muxcode-files-');
  git = new GitService({ baseEnv: fx.baseEnv });
  repo = fx.initRepo('harbor', {
    '.gitignore': 'dist/\n*.log\nsecret.env\n',
    'README.md': '# Harbor\n',
    'package.json': '{ "name": "harbor" }\n',
    'src/index.ts': 'export const x = 1;\n',
    'src/components/CarerHome.tsx': 'export function CarerHome() { return null; }\n',
    'src/components/CarerHomeHeader.tsx': 'export {};\n',
    'src/lib/care.ts': 'export {};\n',
    'docs/carer-home.md': 'notes\n',
    'tests/CarerHome.test.tsx': 'test\n',
    'src/deleted.ts': 'gone\n',
    'assets/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
  });
  rmSync(path.join(repo, 'src/deleted.ts'));
  fx.write(repo, 'notes.md', 'untracked but not ignored\n');
  fx.write(repo, 'dist/bundle.js', 'ignored\n');
  fx.write(repo, 'debug.log', 'ignored\n');
  fx.write(repo, 'secret.env', 'TOKEN=placeholder\n');
  outside = path.join(fx.dir, 'harbor-evil');
  fx.write(outside, 'secret.txt', 'outside\n');
  symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'escape.txt'));
  symlinkSync(outside, path.join(repo, 'escape-dir'));
  symlinkSync(path.join(repo, 'README.md'), path.join(repo, 'readme-link.md'));

  plain = path.join(fx.dir, 'plain');
  for (const f of ['src/main.py', 'node_modules/pkg/index.js', 'dist/out.js', 'build/x.o', '.git/HEAD-not-a-repo', 'file.txt', '.DS_Store', '.env']) {
    fx.write(plain, f, 'x\n');
  }
});

afterAll(() => {
  git.dispose();
  fx.cleanup();
});

describe('resolveInside', () => {
  it('returns the realpath of paths inside cwd (relative, absolute, and symlinks that stay inside)', async () => {
    await expect(resolveInside(repo, 'src/index.ts')).resolves.toBe(path.join(repo, 'src/index.ts'));
    await expect(resolveInside(repo, path.join(repo, 'README.md'))).resolves.toBe(path.join(repo, 'README.md'));
    await expect(resolveInside(repo, 'readme-link.md')).resolves.toBe(path.join(repo, 'README.md'));
    await expect(resolveInside(repo, '.')).resolves.toBe(repo);
    await expect(resolveInside(repo, 'src/../README.md')).resolves.toBe(path.join(repo, 'README.md'));
  });

  it('rejects ../ escapes, a sibling with the same prefix, absolute outside paths and symlink escapes', async () => {
    await expect(resolveInside(repo, '../harbor-evil/secret.txt')).rejects.toThrow(/outside the project/);
    await expect(resolveInside(repo, path.join(outside, 'secret.txt'))).rejects.toThrow(/outside the project/);
    await expect(resolveInside(repo, 'escape.txt')).rejects.toThrow(/outside the project/);
    await expect(resolveInside(repo, 'escape-dir/secret.txt')).rejects.toThrow(/outside the project/);
    await expect(resolveInside(repo, '/etc/hosts')).rejects.toThrow(/outside the project/);
    await expect(resolveInside(repo, 'missing.txt')).rejects.toThrow();
  });

  it('uses the injected realpath', async () => {
    const realpath = vi.fn(async (p: string) => p.replace('/Users/alex/link', '/Users/alex/Projects'));
    await expect(resolveInside('/Users/alex/link/harbor', 'src/a.ts', realpath)).resolves.toBe('/Users/alex/Projects/harbor/src/a.ts');
    expect(realpath).toHaveBeenCalledWith('/Users/alex/link/harbor');
  });
});

describe('list', () => {
  it('lists every child on disk, dirs first then files, marking what git ignores; deleted files are gone', async () => {
    const fs = new FileService({ git });
    const root = await fs.list(repo);
    // Symlinks are listed by name (a link to a directory as a dir); reading through one that escapes is rejected below. Ignored
    // entries are listed and marked, not left out: a tree that hides them hides whole folders people work in (§5.12).
    expect(root.map((e) => `${e.type}:${e.path}${e.ignored ? ' (ignored)' : ''}`)).toEqual([
      'dir:assets', 'dir:dist (ignored)', 'dir:docs', 'dir:escape-dir', 'dir:src', 'dir:tests',
      'file:.gitignore', 'file:debug.log (ignored)', 'file:escape.txt', 'file:notes.md', 'file:package.json', 'file:readme-link.md',
      'file:README.md', 'file:secret.env (ignored)',
    ]);
    const readme = root.find((e) => e.name === 'README.md');
    expect(readme).toEqual({ path: 'README.md', name: 'README.md', type: 'file', size: '# Harbor\n'.length });
    expect(root.find((e) => e.type === 'dir')).not.toHaveProperty('size');

    expect((await fs.list(repo, 'src')).map((e) => `${e.type}:${e.path}`)).toEqual(['dir:src/components', 'dir:src/lib', 'file:src/index.ts']);
    expect((await fs.list(repo, 'src/components/')).map((e) => e.name)).toEqual(['CarerHome.tsx', 'CarerHomeHeader.tsx']);
    expect((await fs.list(repo, './src/lib')).map((e) => e.path)).toEqual(['src/lib/care.ts']);
  });

  it('lists relative to a subdirectory cwd inside a repository', async () => {
    const fs = new FileService({ git });
    expect((await fs.list(path.join(repo, 'src'))).map((e) => e.path)).toEqual(['components', 'lib', 'index.ts']);
  });

  it('lists inside a nested repository (git reports it as one `dir/` entry) from disk', async () => {
    const outer = fx.initRepo('tempo', { 'app.ts': 'a\n' });
    fx.initRepo('tempo/vendor/nested-lib', { 'lib.ts': 'l\n', 'docs/guide.md': 'g\n' });
    const fs = new FileService({ git });
    expect((await fs.list(outer)).map((e) => `${e.type}:${e.path}`)).toEqual(['dir:vendor', 'file:app.ts']);
    expect((await fs.list(outer, 'vendor')).map((e) => `${e.type}:${e.path}`)).toEqual(['dir:vendor/nested-lib']);
    expect((await fs.list(outer, 'vendor/nested-lib')).map((e) => `${e.type}:${e.path}`)).toEqual(['dir:vendor/nested-lib/docs', 'file:vendor/nested-lib/lib.ts']);
  });

  it('rejects escapes and non-directories', async () => {
    const fs = new FileService({ git });
    await expect(fs.list(repo, '..')).rejects.toThrow(/outside the project/);
    await expect(fs.list(repo, 'escape-dir')).rejects.toThrow(/outside the project/);
    await expect(fs.list(repo, 'README.md')).rejects.toThrow(/Not a directory/);
  });

  it('lists plain folders with readdir, dependency and build folders included; never .git or .DS_Store', async () => {
    // WALK_SKIP_DIRS still bounds search (a fuzzy match inside node_modules is noise), but the tree shows those folders: one entry
    // each, whose contents load only when opened. Outside a repository nothing is marked ignored — there is no .gitignore to say so.
    expect(WALK_SKIP_DIRS).toEqual(expect.arrayContaining(['node_modules', '.git', 'dist', 'build', 'out']));
    const fs = new FileService({ git });
    const listed = await fs.list(plain);
    expect(listed.map((e) => `${e.type}:${e.name}`)).toEqual(['dir:build', 'dir:dist', 'dir:node_modules', 'dir:src', 'file:.env', 'file:file.txt']);
    expect(listed.some((e) => e.ignored)).toBe(false);
    expect((await fs.list(plain, 'src'))[0]).toEqual({ path: 'src/main.py', name: 'main.py', type: 'file', size: 2 });
  });
});

describe('read', () => {
  it('reads text with language and size', async () => {
    const fs = new FileService({ git });
    expect(await fs.read(repo, 'src/components/CarerHome.tsx')).toEqual({
      path: 'src/components/CarerHome.tsx', content: 'export function CarerHome() { return null; }\n', truncated: false, binary: false,
      language: 'tsx', size: 45,
    });
    expect((await fs.read(repo, 'readme-link.md')).path).toBe('readme-link.md');
    expect((await fs.read(repo, 'readme-link.md')).language).toBe('markdown');
  });

  it('truncates at maxReadBytes and blanks binaries', async () => {
    const fs = new FileService({ git, maxReadBytes: 8 });
    expect(await fs.read(repo, 'src/index.ts')).toMatchObject({ content: 'export c', truncated: true, size: 20 });
    expect(await new FileService({ git }).read(repo, 'assets/logo.png')).toEqual({ path: 'assets/logo.png', content: '', truncated: false, binary: true, size: 6 });
  });

  it('rejects directories, escapes (../ and symlinks) and missing files', async () => {
    const fs = new FileService({ git });
    await expect(fs.read(repo, 'src')).rejects.toThrow(/Not a file/);
    await expect(fs.read(repo, '')).rejects.toThrow(/Not a file/);
    await expect(fs.read(repo, '../harbor-evil/secret.txt')).rejects.toThrow(/outside the project/);
    await expect(fs.read(repo, 'escape.txt')).rejects.toThrow(/outside the project/);
    await expect(fs.read(repo, 'escape-dir/secret.txt')).rejects.toThrow(/outside the project/);
    await expect(fs.read(repo, path.join(outside, 'secret.txt'))).rejects.toThrow(/outside the project/);
    await expect(fs.read(repo, 'nope.txt')).rejects.toThrow();
  });
});

describe('search', () => {
  it('ranks exact basenames first, then prefixes, and respects .gitignore and limit', async () => {
    const fs = new FileService({ git });
    const hits = (await fs.search(repo, 'CarerHome')).map((e) => e.path);
    expect(hits[0]).toBe('src/components/CarerHome.tsx');
    expect(hits).toEqual(expect.arrayContaining(['src/components/CarerHomeHeader.tsx', 'tests/CarerHome.test.tsx', 'docs/carer-home.md']));
    expect(hits).not.toContain('src/lib/care.ts');

    expect((await fs.search(repo, 'care'))[0]).toEqual({ path: 'src/lib/care.ts', name: 'care.ts', type: 'file' });
    const everything = (await fs.search(repo, 'e', 1000)).map((e) => e.path);
    expect(everything).toEqual(expect.arrayContaining(['README.md', 'notes.md', 'src/index.ts']));
    expect(everything).not.toEqual(expect.arrayContaining(['secret.env']));        // ignored file
    expect(everything.filter((p) => p.startsWith('dist/') || p.endsWith('.log') || p === 'secret.env' || p === 'src/deleted.ts')).toEqual([]);
    expect((await fs.search(repo, 'notes')).map((e) => e.path)).toEqual(['notes.md']);   // untracked, not ignored
    expect(await fs.search(repo, 'c', 2)).toHaveLength(2);
    expect(await fs.search(repo, '   ')).toEqual([]);
    expect(await fs.search(repo, 'zzzz')).toEqual([]);
  });

  it('walks plain folders (skipping node_modules)', async () => {
    const fs = new FileService({ git });
    expect((await fs.search(plain, 'index')).map((e) => e.path)).toEqual([]);
    expect((await fs.search(plain, 'main')).map((e) => e.path)).toEqual(['src/main.py']);
  });
});

describe('fuzzyScore', () => {
  it('is a case-insensitive subsequence match', () => {
    expect(fuzzyScore('chm', 'src/CarerHome.tsx')).not.toBeNull();
    expect(fuzzyScore('CHM', 'src/carerhome.tsx')).not.toBeNull();
    expect(fuzzyScore('xyz', 'src/CarerHome.tsx')).toBeNull();
    expect(fuzzyScore('src/index.ts/more', 'src/index.ts')).toBeNull();
    expect(fuzzyScore('', 'anything')).toBe(0);
  });

  it('favours consecutive runs, segment/word starts and basename matches', () => {
    const s = (q: string, p: string) => fuzzyScore(q, p) as number;
    expect(s('index', 'src/index.ts')).toBeGreaterThan(s('index', 'i/n/d/e/x.ts'));
    expect(s('index', 'src/index.ts')).toBeGreaterThan(s('index', 'src/reindexer.ts'));
    expect(s('util', 'src/util.ts')).toBeGreaterThan(s('util', 'util/src/other.ts'));
    expect(s('ch', 'app/chat.ts')).toBeGreaterThan(s('ch', 'app/each.ts'));
    expect(s('ch', 'src/CarerHome.tsx')).toBeGreaterThan(s('ch', 'src/cashew.tsx'));
    expect(s('carer home', 'docs/carer-home.md')).toBeGreaterThan(s('carerhome', 'docs/c-a-r-e-r-h-o-m-e.md'));
  });

  it('is fast enough for a large tree', () => {
    const paths = Array.from({ length: 20_000 }, (_, i) => `packages/pkg-${i % 50}/src/components/feature-${i}/ComponentName${i}.tsx`);
    const started = performance.now();
    for (const p of paths) fuzzyScore('compname', p);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('languageForPath', () => {
  it('maps extensions and well-known basenames to shiki ids', () => {
    expect(languageForPath('src/App.tsx')).toBe('tsx');
    expect(languageForPath('src/index.ts')).toBe('typescript');
    expect(languageForPath('scripts/build.mjs')).toBe('javascript');
    expect(languageForPath('Dockerfile')).toBe('docker');
    expect(languageForPath('services/api/Makefile')).toBe('make');
    expect(languageForPath('tool.PY')).toBe('python');
    expect(languageForPath('.env.local')).toBe('dotenv');
    expect(languageForPath('config.yml')).toBe('yaml');
    expect(languageForPath('run.sh')).toBe('shellscript');
    expect(languageForPath('README')).toBeUndefined();
    expect(languageForPath('archive.unknownext')).toBeUndefined();
    expect(languageForPath('trailing.')).toBeUndefined();
    expect(languageForPath('x.constructor')).toBeUndefined();
  });
});

describe('repository without visible files', () => {
  it('lists folders git knows nothing about (git lists no empty dirs)', async () => {
    const empty = fx.initRepo('empty-repo');
    mkdirSync(path.join(empty, 'src'));
    mkdirSync(path.join(empty, 'node_modules'));
    const fs = new FileService({ git });
    expect((await fs.list(empty)).map((e) => `${e.type}:${e.name}`)).toEqual(['dir:node_modules', 'dir:src']);
  });

  it('shows nested repositories the outer one ignores, and their contents (a repos/ of clones)', async () => {
    // The case that surfaced this: a tracked repos/ folder holding a README and clones the outer .gitignore excludes. ls-files lists
    // the README, so a listing built from git showed repos/ with one file in it and the clones nowhere.
    const outer = fx.initRepo('workspace', { 'repos/README.md': '# Clones\n', '.gitignore': 'repos/*/\n' });
    const inner = fx.initRepo('workspace/repos/tempo-app', { 'package.json': '{}\n', 'src/index.ts': 'x\n' });
    void inner;
    const fs = new FileService({ git });
    const tagged = (es: { path: string; ignored?: boolean }[]) => es.map((e) => (e.ignored ? `${e.path} (ignored)` : e.path));
    expect(tagged(await fs.list(outer, 'repos'))).toEqual(['repos/tempo-app (ignored)', 'repos/README.md']);
    expect(tagged(await fs.list(outer, 'repos/tempo-app'))).toEqual([
      'repos/tempo-app/src (ignored)', 'repos/tempo-app/package.json (ignored)',
    ]);
  });
});
