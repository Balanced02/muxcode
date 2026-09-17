// FileService editing (ARCHITECTURE §5.12 editing): open (the whole text, BOM, line endings, binary / not UTF-8 / too large, read-only),
// write (in place, a stale version refused unless the bytes are unchanged, a deleted file refused, new files in existing folders), create
// (parents too, never over an existing name), rename (moves, case-only, never over a name, not into itself), remove (to the Trash, the
// entry itself), versions, and every path kept inside the folder — symlinks included.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FILE_CHANGED_MESSAGE } from '@shared/files';
import { FileService } from '../../../../src/main/files/FileService';
import { GitService } from '../../../../src/main/git/GitService';
import { makeGitFixture, type GitFixture } from '../git/gitFixture';

let fx: GitFixture;
let git: GitService;
let repo: string;
let outside: string;
let trashed: string[];
let files: FileService;

const write = (rel: string, data: string | Buffer) => fx.write(repo, rel, data);
const read = (rel: string) => readFileSync(path.join(repo, rel), 'utf8');

beforeAll(() => {
  fx = makeGitFixture('muxcode-edit-');
  git = new GitService({ baseEnv: fx.baseEnv });
});
afterAll(() => {
  git.dispose();
  fx.cleanup();
});
beforeEach(() => {
  repo = fx.initRepo(`harbor-${Math.random().toString(36).slice(2, 8)}`, { 'README.md': '# Harbor\n', 'src/app.ts': 'export const app = 1;\n' });
  outside = path.join(fx.dir, `outside-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, 'secret.txt'), 'outside\n');
  trashed = [];
  files = new FileService({
    git,
    maxEditBytes: 64 * 1024,
    trash: async (p) => {
      trashed.push(p);
      rmSync(p, { recursive: true, force: true });
    },
  });
});
afterEach(() => {
  rmSync(outside, { recursive: true, force: true });
});

describe('open', () => {
  it('the whole text with its version; a BOM is taken off; CRLF files say so; language from the name', async () => {
    const f = await files.open(repo, 'src/app.ts');
    expect(f).toMatchObject({ path: 'src/app.ts', content: 'export const app = 1;\n', binary: false, tooLarge: false, bom: false, eol: 'lf', readOnly: false, language: 'typescript' });
    expect(f.version).toEqual({ mtimeMs: statSync(path.join(repo, 'src/app.ts')).mtimeMs, size: 22, hash: expect.stringMatching(/^[0-9a-f]{40}$/) });

    write('win.txt', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('one\r\ntwo\r\nthree\n')]));
    expect(await files.open(repo, 'win.txt')).toMatchObject({ content: 'one\r\ntwo\r\nthree\n', bom: true, eol: 'crlf' });
  });

  it('binary (NUL) and invalid UTF-8 files open without content; a file over the limit is tooLarge; unwritable is readOnly', async () => {
    write('logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    write('latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9]));   // "café" in Latin-1
    write('big.log', 'x'.repeat(70 * 1024));
    expect(await files.open(repo, 'logo.png')).toMatchObject({ binary: true, content: '' });
    expect(await files.open(repo, 'latin1.txt')).toMatchObject({ binary: true, content: '' });
    expect(await files.open(repo, 'big.log')).toMatchObject({ tooLarge: true, content: '', version: { size: 70 * 1024, hash: '' } });
    write('locked.md', 'read me\n');
    chmodSync(path.join(repo, 'locked.md'), 0o444);
    expect(await files.open(repo, 'locked.md')).toMatchObject({ readOnly: true, content: 'read me\n' });
  });

  it('refuses folders, missing files and anything outside the folder', async () => {
    symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'escape.txt'));
    await expect(files.open(repo, 'src')).rejects.toThrow('Not a file');
    await expect(files.open(repo, 'nope.ts')).rejects.toThrow(/ENOENT/);
    await expect(files.open(repo, 'escape.txt')).rejects.toThrow('outside the project');
    await expect(files.open(repo, '../README.md')).rejects.toThrow('outside the project');
    await expect(files.open(repo, '')).rejects.toThrow('Not a file');
  });
});

describe('write', () => {
  it('saves in place (same inode and mode) and returns the new version; a version from before is refused unless the bytes are the same', async () => {
    const abs = path.join(repo, 'src/app.ts');
    chmodSync(abs, 0o755);
    const before = lstatSync(abs);
    const opened = await files.open(repo, 'src/app.ts');
    const v1 = await files.write(repo, 'src/app.ts', 'export const app = 2;\n', { expected: opened.version });
    expect(read('src/app.ts')).toBe('export const app = 2;\n');
    expect(lstatSync(abs).ino).toBe(before.ino);
    expect(lstatSync(abs).mode & 0o777).toBe(0o755);
    expect(v1).toEqual({ mtimeMs: statSync(abs).mtimeMs, size: 22, hash: (await files.open(repo, 'src/app.ts')).version.hash });

    writeFileSync(abs, 'export const app = 3; // Claude\n');   // changed on disk meanwhile
    await expect(files.write(repo, 'src/app.ts', 'mine\n', { expected: v1 })).rejects.toThrow(FILE_CHANGED_MESSAGE);
    expect(read('src/app.ts')).toBe('export const app = 3; // Claude\n');
    await files.write(repo, 'src/app.ts', 'mine\n');                                      // no version: saved anyway
    expect(read('src/app.ts')).toBe('mine\n');

    const v2 = (await files.open(repo, 'src/app.ts')).version;
    writeFileSync(abs, 'mine\n');                                                          // touched, same bytes: not a conflict
    const touched = { ...v2, mtimeMs: v2.mtimeMs - 1000 };
    await expect(files.write(repo, 'src/app.ts', 'shorter\n', { expected: touched })).resolves.toMatchObject({ size: 8 });
    expect(read('src/app.ts')).toBe('shorter\n');                                          // cut to the new length
  });

  it('keeps a BOM when asked; creates a new file in an existing folder; refuses a deleted file with a version, a missing folder, the limit and outside paths', async () => {
    await files.write(repo, 'src/bom.txt', 'hello\n', { bom: true });
    expect([...readFileSync(path.join(repo, 'src/bom.txt')).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const v = (await files.open(repo, 'src/bom.txt')).version;
    rmSync(path.join(repo, 'src/bom.txt'));
    await expect(files.write(repo, 'src/bom.txt', 'again\n', { expected: v })).rejects.toThrow(FILE_CHANGED_MESSAGE);
    await expect(files.write(repo, 'src/bom.txt', 'again\n')).resolves.toMatchObject({ size: 6 });
    await expect(files.write(repo, 'nope/new.ts', 'x')).rejects.toThrow('Folder not found: nope');
    await expect(files.write(repo, 'src/big.txt', 'x'.repeat(65 * 1024))).rejects.toThrow("can't be saved here");

    symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'escape.txt'));
    symlinkSync(outside, path.join(repo, 'escape-dir'));
    await expect(files.write(repo, 'escape.txt', 'pwned')).rejects.toThrow('outside the project');
    await expect(files.write(repo, 'escape-dir/new.txt', 'pwned')).rejects.toThrow('outside the project');
    await expect(files.write(repo, '../outside.txt', 'pwned')).rejects.toThrow('outside the project');
    expect(readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('outside\n');
    expect(existsSync(path.join(outside, 'new.txt'))).toBe(false);
  });
});

describe('create, rename, remove, versions', () => {
  it('create: files and folders, missing parents too; never over an existing name; bad names refused', async () => {
    expect(await files.create(repo, 'src/screens/CarerHome.tsx', 'file')).toEqual({ path: 'src/screens/CarerHome.tsx', name: 'CarerHome.tsx', type: 'file', size: 0 });
    expect(read('src/screens/CarerHome.tsx')).toBe('');
    expect(await files.create(repo, 'docs/guides/', 'dir')).toEqual({ path: 'docs/guides', name: 'guides', type: 'dir' });
    expect(statSync(path.join(repo, 'docs/guides')).isDirectory()).toBe(true);
    expect((await files.list(repo, 'src')).map((e) => e.name)).toContain('screens');   // the listing cache doesn't hide it
    await expect(files.create(repo, 'src/app.ts', 'file')).rejects.toThrow('“src/app.ts” already exists');
    await expect(files.create(repo, 'README.md/x', 'file')).rejects.toThrow('Not a folder: README.md');
    await expect(files.create(repo, 'a//b', 'file')).rejects.toThrow('empty folder names');
    await expect(files.create(repo, '../x', 'file')).rejects.toThrow('isn\'t a valid name');
    await expect(files.create(repo, '', 'dir')).rejects.toThrow('Enter a name');
    symlinkSync(outside, path.join(repo, 'escape-dir'));
    await expect(files.create(repo, 'escape-dir/x.txt', 'file')).rejects.toThrow('outside the project');
  });

  it('rename: moves files and folders (parents created), case-only renames, never over a name, not into itself; a symlink moves itself', async () => {
    write('src/lib/care.ts', 'export {};\n');
    expect(await files.rename(repo, 'src/lib/care.ts', 'src/care/index.ts')).toEqual({ path: 'src/care/index.ts', name: 'index.ts', type: 'file', size: 11 });
    expect(existsSync(path.join(repo, 'src/lib/care.ts'))).toBe(false);
    expect(await files.rename(repo, 'src/care', 'src/carer')).toEqual({ path: 'src/carer', name: 'carer', type: 'dir' });
    expect(read('src/carer/index.ts')).toBe('export {};\n');
    await expect(files.rename(repo, 'src/carer/index.ts', 'README.md')).rejects.toThrow('“README.md” already exists');
    await expect(files.rename(repo, 'src', 'src/inner')).rejects.toThrow("can't be moved into itself");
    await expect(files.rename(repo, 'missing.ts', 'x.ts')).rejects.toThrow('Not found: missing.ts');
    const caseOnly = await files.rename(repo, 'README.md', 'readme.md');
    expect(caseOnly.path).toBe('readme.md');

    symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'link.txt'));
    await files.rename(repo, 'link.txt', 'moved-link.txt');
    expect(readlinkSync(path.join(repo, 'moved-link.txt'))).toBe(path.join(outside, 'secret.txt'));
    expect(existsSync(path.join(outside, 'secret.txt'))).toBe(true);
  });

  it('remove: to the Trash, the entry itself (a symlink, not its target); the folder itself and missing entries refused; versions', async () => {
    write('notes/todo.md', 'x\n');
    await files.remove(repo, 'notes');
    expect(trashed).toEqual([path.join(await import('node:fs').then((m) => m.realpathSync(repo)), 'notes')]);
    symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'link.txt'));
    await files.remove(repo, 'link.txt');
    expect(existsSync(path.join(outside, 'secret.txt'))).toBe(true);
    await expect(files.remove(repo, '')).rejects.toThrow("can't be deleted here");
    await expect(files.remove(repo, 'gone.md')).rejects.toThrow('Not found: gone.md');
    await expect(new FileService({ git }).remove(repo, 'README.md')).rejects.toThrow("Trash isn't available");

    const abs = path.join(repo, 'src/app.ts');
    expect(await files.versions(repo, ['src/app.ts', 'src', 'missing.ts', '../x'])).toEqual({
      'src/app.ts': { mtimeMs: statSync(abs).mtimeMs, size: statSync(abs).size }, src: null, 'missing.ts': null, '../x': null,
    });
  });
});
