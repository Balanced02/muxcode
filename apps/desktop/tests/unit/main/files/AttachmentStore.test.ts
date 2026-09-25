// AttachmentStore (ARCHITECTURE §4 conversations.saveAttachment): media with no path on disk is written into MuxCode's own folder,
// <MUXCODE_HOME>/.muxcode/attachments/<conversationId>/, under a content-hash prefix and a sanitised name; de-duplicated by content,
// capped at 25 MB, and never anywhere else. The app home is a temp MUXCODE_HOME (ARCHITECTURE §0 rule 8).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_ATTACHMENT_BYTES } from '@shared/attachments';
import { AttachmentStore } from '../../../../src/main/files/AttachmentStore';
import { homeDir } from '../../../../src/main/paths';
import { makeTempHome, type TempHome } from '../../../fixtures/home.mjs';

const CONV = 'conv-harbor-layout';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const bytes = (text: string) => new TextEncoder().encode(text);

let h: TempHome;
let store: AttachmentStore;
let root: string;
const savedHome = process.env.MUXCODE_HOME;

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-attachments-' });
  process.env.MUXCODE_HOME = h.home;
  root = path.join(homeDir(), '.muxcode', 'attachments');   // what services.ts passes
  store = new AttachmentStore({ dir: root });
});

afterEach(() => {
  h.cleanup();
  if (savedHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedHome;
});

/** Every file under the temp home, relative to it. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(h.home, p));
    }
  };
  walk(dir);
  return out.sort();
}

describe('AttachmentStore.save', () => {
  it('writes the bytes into <home>/.muxcode/attachments/<conversation>/ as <sha256 prefix>-<name>, and returns the absolute path', async () => {
    const file = await store.save(CONV, { name: 'Screenshot 2026-09-24 at 10.00.00.png', type: 'image/png', data: PNG });
    const hash = createHash('sha256').update(PNG).digest('hex').slice(0, 16);
    expect(file).toBe(path.join(h.home, '.muxcode', 'attachments', CONV, `${hash}-Screenshot-2026-09-24-at-10.00.00.png`));
    expect(path.isAbsolute(file)).toBe(true);
    expect(new Uint8Array(fs.readFileSync(file))).toEqual(PNG);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(filesUnder(h.home)).toEqual([path.relative(h.home, file)]);   // no temp file left behind
  });

  it('sanitises the name: no path, no separators, no dot file, no control characters, length-capped, extension kept', async () => {
    const cases: [string, string, string][] = [
      ['../../../etc/passwd', 'text/plain', 'passwd.txt'],
      ['..\\..\\Windows\\evil.png', 'image/png', 'evil.png'],
      ['.env', '', 'env'],
      ['..', 'image/png', 'image.png'],
      ['', 'image/png', 'image.png'],
      ['-rf.png', 'image/png', 'rf.png'],
      ['a\u0000b\nc\u202Egnp.exe', '', 'abcgnp.exe'],
      ['report "final".pdf', 'application/pdf', 'report-final.pdf'],
      ['image', 'image/jpeg', 'image.jpg'],
    ];
    for (const [name, type, expected] of cases) {
      const file = await store.save(CONV, { name, type, data: bytes(`content of ${JSON.stringify(name)}`) });
      expect(path.dirname(file), name).toBe(path.join(root, CONV));
      expect(path.basename(file).slice(17), name).toBe(expected);
    }
    const long = await store.save(CONV, { name: `${'ü'.repeat(300)}.png`, type: 'image/png', data: bytes('long') });
    const base = path.basename(long).slice(17);
    expect(base.endsWith('.png')).toBe(true);
    expect(Buffer.byteLength(base, 'utf8')).toBeLessThanOrEqual(100);
    expect(Buffer.byteLength(path.basename(long), 'utf8')).toBeLessThan(255);
  });

  it('de-duplicates by content: the same bytes return the file already there, whatever they are called now', async () => {
    const first = await store.save(CONV, { name: 'shot.png', type: 'image/png', data: PNG });
    const again = await store.save(CONV, { name: 'copy of shot.png', type: 'image/png', data: new Uint8Array(PNG) });
    expect(again).toBe(first);
    const other = await store.save(CONV, { name: 'shot.png', type: 'image/png', data: new Uint8Array([...PNG, 9]) });
    expect(other).not.toBe(first);
    expect(fs.readdirSync(path.join(root, CONV))).toHaveLength(2);
    // Another session keeps its own copy: a session's folder is its own (removed with it).
    const elsewhere = await store.save('conv-2', { name: 'shot.png', type: 'image/png', data: PNG });
    expect(path.dirname(elsewhere)).toBe(path.join(root, 'conv-2'));
  });

  it('refuses more than 25 MB with a clear message, and writes nothing', async () => {
    const big = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
    await expect(store.save(CONV, { name: 'movie.mov', type: 'video/quicktime', data: big })).rejects.toThrow(
      '“movie.mov” is 25.0 MB. Attachments can be at most 25 MB.',
    );
    expect(fs.existsSync(root)).toBe(false);
    // Exactly the cap is fine.
    const edge = await store.save(CONV, { name: 'edge.bin', type: '', data: new Uint8Array(MAX_ATTACHMENT_BYTES) });
    expect(fs.statSync(edge).size).toBe(MAX_ATTACHMENT_BYTES);
  });

  it('stays inside its folder: a conversation id that is not one plain path segment is refused', async () => {
    for (const id of ['../escape', '..', '.', 'a/b', 'a\\b', '', ' conv', '/abs', 'conv\u0000x', 'x'.repeat(200)]) {
      await expect(store.save(id, { name: 'a.png', type: 'image/png', data: PNG }), JSON.stringify(id)).rejects.toThrow('Unknown session');
    }
    expect(fs.existsSync(path.join(h.home, '.muxcode', 'escape'))).toBe(false);
    expect(fs.existsSync(root) ? filesUnder(root) : []).toEqual([]);
  });

  it('refuses a symlink planted where the conversation folder should be, instead of writing through it', async () => {
    const target = path.join(h.home, 'elsewhere');
    fs.mkdirSync(target);
    fs.mkdirSync(root, { recursive: true });
    fs.symlinkSync(target, path.join(root, CONV));
    await expect(store.save(CONV, { name: 'a.png', type: 'image/png', data: PNG })).rejects.toThrow('not a folder');
    expect(fs.readdirSync(target)).toEqual([]);
  });

  it('refuses a malformed upload', async () => {
    await expect(store.save(CONV, null)).rejects.toThrow('Nothing to attach');
    await expect(store.save(CONV, { name: 'a.png', type: 'image/png', data: 'iVBORw0KGgo=' })).rejects.toThrow('Nothing to attach');
    await expect(store.save(CONV, { name: 'a.png', type: 'image/png', data: [1, 2, 3] })).rejects.toThrow('Nothing to attach');
    // An ArrayBuffer or a Buffer is fine (what a structured clone may hand over).
    expect(await store.save(CONV, { name: 'a.bin', type: '', data: PNG.buffer.slice(0) })).toMatch(/-a\.bin$/);
    expect(await store.save(CONV, { name: 'b.bin', type: '', data: Buffer.from('b') })).toMatch(/-b\.bin$/);
  });
});

describe('AttachmentStore.removeConversation', () => {
  it('deletes the conversation folder and nothing else; a missing folder is fine', async () => {
    await store.save(CONV, { name: 'a.png', type: 'image/png', data: PNG });
    const keep = await store.save('conv-2', { name: 'a.png', type: 'image/png', data: PNG });
    await store.removeConversation(CONV);
    expect(fs.existsSync(path.join(root, CONV))).toBe(false);
    expect(fs.existsSync(keep)).toBe(true);
    await expect(store.removeConversation(CONV)).resolves.toBeUndefined();
    await expect(store.removeConversation('../conv-2')).rejects.toThrow('Unknown session');
    expect(fs.existsSync(keep)).toBe(true);
  });

  it('unlinks a symlink in place of the folder without emptying its target', async () => {
    const target = path.join(h.home, 'elsewhere');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
    fs.mkdirSync(root, { recursive: true });
    fs.symlinkSync(target, path.join(root, CONV));
    await store.removeConversation(CONV);
    expect(fs.existsSync(path.join(root, CONV))).toBe(false);
    expect(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('keep');
  });
});
