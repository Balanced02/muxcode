// Tool image store (ARCHITECTURE §5.8 Tool images): content-addressed files, muxcode-image:// URLs that resolve only to those files, and
// oldest-first pruning past the cap.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TOOL_IMAGE_SCHEME, ToolImageStore } from '../../../../src/main/sessions/toolImages';
import { makeTempDir } from '../../../fixtures/home.mjs';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGO4WR4ORww4OQCI9BPV/7AqoAAAAABJRU5ErkJggg==';
let root: string;

beforeEach(() => { root = makeTempDir('muxcode-toolimages-'); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('ToolImageStore', () => {
  it('returns a URL at once, writes the decoded image once per content, and resolves only its own URLs to files', async () => {
    const dir = path.join(root, 'cache', 'tool-images');
    const store = new ToolImageStore({ dir });
    const a = store.put({ mediaType: 'image/png', data: PNG })!;
    const again = store.put({ mediaType: 'IMAGE/PNG', data: PNG })!;
    expect(a.src).toMatch(new RegExp(`^${TOOL_IMAGE_SCHEME}://tool/[0-9a-f]{64}\\.png$`));
    expect(again).toEqual(a);
    expect(a.mediaType).toBe('image/png');
    const file = await store.fileFor(a.src);
    expect(file && fs.readFileSync(file)).toEqual(Buffer.from(PNG, 'base64'));
    expect(fs.readdirSync(dir)).toHaveLength(1);
    expect((fs.statSync(dir).mode & 0o777).toString(8)).toBe('700');

    expect(store.put({ mediaType: 'image/jpeg', data: PNG })!.src).toMatch(/\.jpg$/);
    expect(store.put({ mediaType: 'image/svg+xml', data: PNG })).toBeUndefined();
    expect(store.put({ mediaType: 'image/png', data: '' })).toBeUndefined();
    for (const bad of [
      `${TOOL_IMAGE_SCHEME}://tool/../../etc/passwd`, `${TOOL_IMAGE_SCHEME}://tool/%2e%2e%2fsecret.png`, `${TOOL_IMAGE_SCHEME}://other/${path.basename(file!)}`,
      `file://${file}`, `${TOOL_IMAGE_SCHEME}://tool/${'0'.repeat(64)}.png`, 'not a url',
    ]) {
      await expect(store.fileFor(bad), bad).resolves.toBeUndefined();
    }
  });

  it('a new store finds images written before; a deleted file is written again on the next put', async () => {
    const dir = path.join(root, 'images');
    const first = new ToolImageStore({ dir });
    const { src } = first.put({ mediaType: 'image/png', data: PNG })!;
    const file = (await first.fileFor(src))!;
    const second = new ToolImageStore({ dir });
    expect(await second.fileFor(src)).toBe(file);
    fs.rmSync(file);
    expect(await second.fileFor(src)).toBeUndefined();
    second.put({ mediaType: 'image/png', data: PNG });
    expect(await second.fileFor(src)).toBe(file);
  });

  it('prune deletes the oldest images while the cache is over its cap', async () => {
    const dir = path.join(root, 'images');
    const store = new ToolImageStore({ dir, maxBytes: 1_000_000, targetBytes: 1_000_000 });
    const blobs = [0, 1, 2].map((i) => Buffer.alloc(400_000, i).toString('base64'));
    const srcs: string[] = [];
    for (const [i, data] of blobs.entries()) {
      const { src } = store.put({ mediaType: 'image/png', data })!;
      const file = (await store.fileFor(src))!;
      fs.utimesSync(file, 1_000 + i, 1_000 + i);
      srcs.push(src);
    }
    await store.prune();
    expect(await store.fileFor(srcs[0]!)).toBeUndefined();
    expect(await store.fileFor(srcs[1]!)).toBeDefined();
    expect(await store.fileFor(srcs[2]!)).toBeDefined();
  });

  it('forgetFrom deletes the images a deleted session\'s transcripts carried, sidecars included, and nothing else', async () => {
    const dir = path.join(root, 'cache', 'tool-images');
    const store = new ToolImageStore({ dir });
    const OTHER = Buffer.from('another picture').toString('base64');
    const mine = store.put({ mediaType: 'image/png', data: PNG })!;
    const sub = store.put({ mediaType: 'image/jpeg', data: PNG })!;
    const kept = store.put({ mediaType: 'image/png', data: OTHER })!;
    for (const u of [mine, sub, kept]) await store.fileFor(u.src);
    const block = (mediaType: string, data: string) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
    const line = (b: unknown) => `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [b] }] } })}\n`;
    const transcript = path.join(root, 'sid.jsonl');
    fs.writeFileSync(transcript, `${line(block('image/png', PNG))}{"type":"assistant"}\n{"torn`);
    const sidecar = path.join(root, 'sid', 'subagents');
    fs.mkdirSync(sidecar, { recursive: true });
    fs.writeFileSync(path.join(sidecar, 'agent-1.jsonl'), line(block('image/jpeg', PNG)));
    fs.symlinkSync(path.join(root, 'elsewhere.jsonl'), path.join(sidecar, 'agent-2.jsonl'));

    expect(await store.forgetFrom([transcript, path.join(root, 'sid'), path.join(root, 'missing.jsonl')])).toBe(2);
    await expect(store.fileFor(mine.src)).resolves.toBeUndefined();
    await expect(store.fileFor(sub.src)).resolves.toBeUndefined();
    await expect(store.fileFor(kept.src)).resolves.toBeTruthy();
    // The cache is derived: the same image put again (another session that carries it loading) is written again.
    store.put({ mediaType: 'image/png', data: PNG });
    await expect(store.fileFor(mine.src)).resolves.toBeTruthy();
  });
});
