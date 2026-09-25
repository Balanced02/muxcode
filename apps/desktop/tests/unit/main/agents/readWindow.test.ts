// A Read monitor's lines from disk (src/main/agents/readWindow.ts, ARCHITECTURE §5.8f): only inside the project after realpath, never a
// secret-looking file (by name before it is opened, by realpath, by content), text only, capped. Temp dirs only; placeholder content.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READ_LINE_CHARS, READ_WINDOW_LINES } from '@shared/transcript/agentActivity';
import { READ_MAX_BYTES, readWindow } from '../../../../src/main/agents/readWindow';
import { makeTempDir } from '../../../fixtures/home.mjs';

let base: string;
let root: string;
let outside: string;

const write = (rel: string, body: string | Buffer, dir = root) => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  return p;
};
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');

beforeEach(() => {
  base = makeTempDir('muxcode-read-window-');
  root = path.join(base, 'harbor');
  outside = path.join(base, 'elsewhere');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('readWindow', () => {
  it('reads the window around the range: a few lines above it, READ_WINDOW_LINES in all, with the total', async () => {
    const file = write('src/berths.ts', `${numbered(100)}\n`);
    expect(await readWindow({ file, root, startLine: 50 })).toEqual({
      state: 'lines', firstLine: 47, totalLines: 100, lines: Array.from({ length: READ_WINDOW_LINES }, (_, i) => `line ${47 + i}`),
    });
    const whole = await readWindow({ file, root });
    expect(whole).toMatchObject({ state: 'lines', firstLine: 1, totalLines: 100 });
    expect(whole.state === 'lines' && whole.lines[0]).toBe('line 1');
    const end = await readWindow({ file, root, startLine: 95 });
    // Near the end the window starts higher, so it is still READ_WINDOW_LINES long.
    expect(end).toMatchObject({ state: 'lines', firstLine: 61, totalLines: 100 });
    expect(end.state === 'lines' && end.lines).toHaveLength(READ_WINDOW_LINES);
    expect(end.state === 'lines' && end.lines.at(-1)).toBe('line 100');
    // A relative path resolves against the root.
    expect(await readWindow({ file: 'src/berths.ts', root, startLine: 1 })).toMatchObject({ state: 'lines', firstLine: 1 });
  });

  it('counts lines as an editor does: CRLF, a final newline, a BOM, an empty file', async () => {
    expect(await readWindow({ file: write('crlf.ts', 'one\r\ntwo\r\n'), root })).toEqual({ state: 'lines', firstLine: 1, totalLines: 2, lines: ['one', 'two'] });
    expect(await readWindow({ file: write('open.ts', 'one\ntwo'), root })).toEqual({ state: 'lines', firstLine: 1, totalLines: 2, lines: ['one', 'two'] });
    expect(await readWindow({ file: write('blank-end.ts', 'one\n\n'), root })).toEqual({ state: 'lines', firstLine: 1, totalLines: 2, lines: ['one', ''] });
    expect(await readWindow({ file: write('bom.ts', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('first\n')])), root }))
      .toEqual({ state: 'lines', firstLine: 1, totalLines: 1, lines: ['first'] });
    expect(await readWindow({ file: write('empty.ts', ''), root })).toEqual({ state: 'lines', firstLine: 1, totalLines: 0, lines: [] });
  });

  it('clips long lines to READ_LINE_CHARS and says so', async () => {
    const r = await readWindow({ file: write('wide.ts', `${'w'.repeat(READ_LINE_CHARS * 2)}\nshort\n`), root });
    expect(r.state === 'lines' && r.lines[0]).toHaveLength(READ_LINE_CHARS);
    expect(r.state === 'lines' && r.lines[0]!.endsWith('…')).toBe(true);
    expect(r).toMatchObject({ truncated: true });
    expect(await readWindow({ file: write('narrow.ts', 'short\n'), root })).not.toHaveProperty('truncated');
  });

  it('stays small whatever the file: at most READ_WINDOW_LINES lines of READ_LINE_CHARS (a broadcast event carries it)', async () => {
    const file = write('src/wide.ts', Array.from({ length: 1_200 }, (_, i) => `${i} ${'w'.repeat(3_000)}`).join('\n'));
    const r = await readWindow({ file, root, startLine: 600 });
    expect(r).toMatchObject({ state: 'lines', truncated: true, totalLines: 1_200 });
    expect(JSON.stringify(r).length).toBeLessThan(READ_WINDOW_LINES * (READ_LINE_CHARS + 4) + 200);
  });

  it('refuses paths out of the project: .., an absolute path elsewhere, a symlink out (file or folder), a missing file outside', async () => {
    const away = write('notes.md', 'far away\n', outside);
    expect(await readWindow({ file: path.join(root, '..', 'elsewhere', 'notes.md'), root })).toEqual({ state: 'hidden', reason: 'outside' });
    expect(await readWindow({ file: '../elsewhere/notes.md', root })).toEqual({ state: 'hidden', reason: 'outside' });
    expect(await readWindow({ file: away, root })).toEqual({ state: 'hidden', reason: 'outside' });
    fs.symlinkSync(away, path.join(root, 'link.md'));
    expect(await readWindow({ file: path.join(root, 'link.md'), root })).toEqual({ state: 'hidden', reason: 'outside' });
    fs.symlinkSync(outside, path.join(root, 'linked-dir'));
    expect(await readWindow({ file: path.join(root, 'linked-dir', 'notes.md'), root })).toEqual({ state: 'hidden', reason: 'outside' });
    expect(await readWindow({ file: path.join(outside, 'missing.md'), root })).toEqual({ state: 'hidden', reason: 'outside' });
    // A symlink inside the project to a file inside it is fine.
    fs.symlinkSync(write('src/real.ts', 'real\n'), path.join(root, 'alias.ts'));
    expect(await readWindow({ file: path.join(root, 'alias.ts'), root })).toMatchObject({ state: 'lines', lines: ['real'] });
  });

  it('never opens a file whose name looks secret, and catches one behind an innocent symlink', async () => {
    const env = write('.env', 'HARBOR_MODE=placeholder\n');
    const open = vi.spyOn(fs.promises, 'open');
    const realpath = vi.spyOn(fs.promises, 'realpath');
    expect(await readWindow({ file: env, root })).toEqual({ state: 'hidden', reason: 'secret' });
    expect(await readWindow({ file: path.join(root, 'config', 'server.KEY'), root })).toEqual({ state: 'hidden', reason: 'secret' });
    expect(open).not.toHaveBeenCalled();
    expect(realpath).not.toHaveBeenCalled();
    open.mockClear();
    fs.symlinkSync(env, path.join(root, 'settings.txt'));
    expect(await readWindow({ file: path.join(root, 'settings.txt'), root })).toEqual({ state: 'hidden', reason: 'secret' });
    expect(open).not.toHaveBeenCalled();
  });

  it('hides lines that hold a credential', async () => {
    const key = `${'-----BEGIN ' + 'PRIVATE KEY-----'}\nMIIEvQIBADANBg\n`;
    expect(await readWindow({ file: write('src/fixture.ts', `export const x = 1;\nconst pem = \`${key}\`;\n`), root })).toEqual({ state: 'hidden', reason: 'secret' });
    // Outside the window it is not shown, so it does not hide the window.
    const far = write('src/far.ts', `${numbered(200)}\n${'sk-' + 'ant-'}${'x'.repeat(20)}\n`);
    expect(await readWindow({ file: far, root, startLine: 1 })).toMatchObject({ state: 'lines', firstLine: 1 });
  });

  it('text only: a NUL byte or invalid UTF-8 is binary', async () => {
    expect(await readWindow({ file: write('img.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), root })).toEqual({ state: 'hidden', reason: 'binary' });
    expect(await readWindow({ file: write('latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])), root })).toEqual({ state: 'hidden', reason: 'binary' });
    expect(await readWindow({ file: write('utf8.txt', 'café ⚓\n'), root })).toMatchObject({ state: 'lines', lines: ['café ⚓'] });
  });

  it('too large, missing, a folder, a FIFO (without blocking)', async () => {
    expect(READ_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(await readWindow({ file: write('big.log', 'x'.repeat(2048)), root, maxBytes: 1024 })).toEqual({ state: 'hidden', reason: 'large' });
    expect(await readWindow({ file: path.join(root, 'missing.ts'), root })).toEqual({ state: 'hidden', reason: 'unreadable' });
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    expect(await readWindow({ file: path.join(root, 'src'), root })).toEqual({ state: 'hidden', reason: 'unreadable' });
    const fifo = path.join(root, 'pipe');
    execFileSync('mkfifo', [fifo]);
    expect(await readWindow({ file: fifo, root })).toEqual({ state: 'hidden', reason: 'unreadable' });
    expect(await readWindow({ file: '', root })).toEqual({ state: 'hidden', reason: 'unreadable' });
    expect(await readWindow({ file: 'a\0b', root })).toEqual({ state: 'hidden', reason: 'unreadable' });
    expect(await readWindow({ file: 'x.ts', root: path.join(base, 'no-such-root') })).toEqual({ state: 'hidden', reason: 'unreadable' });
  });
});
