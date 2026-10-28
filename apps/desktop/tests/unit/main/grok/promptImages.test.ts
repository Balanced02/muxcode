// Image blocks for a Grok prompt (ARCHITECTURE §5.4c): the text stays whole, and each image @mention is read against the session cwd.
// Temp dirs only. No grok process.
import { chmodSync, closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_ATTACHMENT_BYTES } from '@shared/attachments';
import { IMAGE_MENTION_EXTENSIONS } from '@shared/mentions';
import { grokPromptBlocks } from '../../../../src/main/grok/promptImages';

const MIME: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
};

let dir: string;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  dir = mkdtempSync(path.join(os.tmpdir(), 'muxcode-prompt-images-'));
  return dir;
}

describe('grokPromptBlocks', () => {
  it('keeps the text and adds one image block per image mention, in order', () => {
    const cwd = temp();
    writeFileSync(path.join(cwd, 'b.png'), Buffer.from('bee'));
    writeFileSync(path.join(cwd, 'a.PNG'), Buffer.from('ay'));
    const text = 'see @b.png then @a.PNG';
    expect(grokPromptBlocks(text, cwd)).toEqual([
      { type: 'text', text },
      { type: 'image', mimeType: 'image/png', data: Buffer.from('bee').toString('base64') },
      { type: 'image', mimeType: 'image/png', data: Buffer.from('ay').toString('base64') },
    ]);
  });

  it('reads a quoted path, an absolute path and a path outside the cwd, and reads a duplicate once', () => {
    const root = temp();
    const cwd = path.join(root, 'repo');
    mkdirSync(path.join(cwd, 'docs'), { recursive: true });
    writeFileSync(path.join(cwd, 'docs', 'my shot.png'), Buffer.from('quoted'));
    writeFileSync(path.join(root, 'outside.png'), Buffer.from('out'));
    const abs = path.join(root, 'saved.png');
    writeFileSync(abs, Buffer.from('abs'));
    const quoted = 'look\n\n@"docs/my shot.png"';
    expect(grokPromptBlocks(quoted, cwd)[1]).toEqual({ type: 'image', mimeType: 'image/png', data: Buffer.from('quoted').toString('base64') });
    expect(grokPromptBlocks('@../outside.png', cwd)[1]).toMatchObject({ data: Buffer.from('out').toString('base64') });
    expect(grokPromptBlocks(`@${abs}`, cwd)[1]).toMatchObject({ data: Buffer.from('abs').toString('base64') });
    writeFileSync(path.join(cwd, 'a.png'), Buffer.from('once'));
    expect(grokPromptBlocks('@a.png and @a.png', cwd)).toHaveLength(2);
  });

  it('follows a symlink and knows every image extension', () => {
    const cwd = temp();
    writeFileSync(path.join(cwd, 'real.png'), Buffer.from('px'));
    symlinkSync(path.join(cwd, 'real.png'), path.join(cwd, 'link.png'));
    expect(grokPromptBlocks('@link.png', cwd)[1]).toMatchObject({ data: Buffer.from('px').toString('base64') });
    for (const ext of IMAGE_MENTION_EXTENSIONS) {
      writeFileSync(path.join(cwd, `pic.${ext}`), Buffer.from([1]));
      expect(grokPromptBlocks(`@pic.${ext}`, cwd)[1], ext).toMatchObject({ type: 'image', mimeType: MIME[ext] });
    }
  });

  it('leaves a file mention as text and does not read it', () => {
    const cwd = temp();
    expect(grokPromptBlocks('read @missing.md', cwd)).toEqual([{ type: 'text', text: 'read @missing.md' }]);
    expect(grokPromptBlocks('hello', cwd)).toEqual([{ type: 'text', text: 'hello' }]);
  });

  it('refuses a missing, empty, non-file, unreadable or oversized image before any block is returned', () => {
    const cwd = temp();
    expect(() => grokPromptBlocks('look\n\n@missing.png', cwd)).toThrow("Couldn't attach missing.png: the file is not there.");
    writeFileSync(path.join(cwd, 'empty.png'), Buffer.alloc(0));
    expect(() => grokPromptBlocks('@empty.png', cwd)).toThrow("Couldn't attach empty.png: the file is empty.");
    mkdirSync(path.join(cwd, 'dir.png'));
    expect(() => grokPromptBlocks('@dir.png', cwd)).toThrow("Couldn't attach dir.png: it is not a file.");

    const locked = path.join(cwd, 'locked');
    mkdirSync(locked);
    writeFileSync(path.join(locked, 'shot.png'), Buffer.from([1]));
    chmodSync(locked, 0);
    try {
      expect(() => grokPromptBlocks(`@${path.join(locked, 'shot.png')}`, cwd)).toThrow("Couldn't attach shot.png: MuxCode can't read it.");
    } finally {
      chmodSync(locked, 0o755);
    }

    const big = path.join(cwd, 'big.png');
    const fd = openSync(big, 'w');
    try { ftruncateSync(fd, MAX_ATTACHMENT_BYTES + 1); } finally { closeSync(fd); }
    expect(() => grokPromptBlocks('@big.png', cwd)).toThrow(/Couldn't attach big.png: .*at most 25 MB/);
  });
});
