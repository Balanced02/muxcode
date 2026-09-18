// Blob refs and chunking (docs/REMOTE.md §2.4 step 5).

import { describe, expect, it } from 'vitest';
import { BLOB_CHUNK_BYTES, BLOB_MAX_BYTES, blobRef, chunkAt, chunksOf, isBlobRef, parseBlobRef, toBlobRef } from '@protocol/blobs';
import { MAX_FRAME_BYTES } from '@protocol/frames';

const SHA = 'ab'.repeat(32);

describe('refs', () => {
  it('formats and parses a content-addressed ref', () => {
    expect(blobRef(SHA)).toBe(`muxblob://${SHA}`);
    expect(parseBlobRef(blobRef(SHA))).toEqual({ sha256: SHA });
    expect(isBlobRef(`muxblob://${SHA}`)).toBe(true);
  });

  it('refuses anything that is not a digest', () => {
    expect(() => blobRef('not-a-digest')).toThrow();
    expect(() => blobRef(SHA.toUpperCase())).toThrow();
    for (const bad of [undefined, null, 42, '', 'muxblob://', `muxblob://${SHA}/x`, `muxblob://${SHA.slice(1)}`, `file:///Users/alex/secret`, `muxblob://${SHA.toUpperCase()}`]) {
      expect(parseBlobRef(bad), String(bad)).toBeUndefined();
      expect(isBlobRef(bad), String(bad)).toBe(false);
    }
  });

  it('rewrites a tool-image URL without reading a byte', () => {
    expect(toBlobRef(`muxcode-image://tool/${SHA}.png`)).toBe(`muxblob://${SHA}`);
    expect(toBlobRef(`muxcode-image://tool/${SHA}.jpg`)).toBe(`muxblob://${SHA}`);
  });

  it('rewrites nothing else', () => {
    for (const bad of [
      undefined, 42, 'data:image/png;base64,AAAA', `muxcode-image://tool/${SHA}.svg`, `muxcode-image://other/${SHA}.png`,
      `muxcode-image://tool/../../${SHA}.png`, `https://example.com/${SHA}.png`, `muxblob://${SHA}`,
    ]) {
      expect(toBlobRef(bad), String(bad)).toBeUndefined();
    }
  });
});

describe('chunking', () => {
  it('fits a chunk plus its envelope inside the listener frame cap', () => {
    expect(BLOB_CHUNK_BYTES).toBeLessThan(MAX_FRAME_BYTES);
  });

  it('sends one done chunk for an empty blob, so the phone never waits for one', () => {
    expect(chunksOf(0)).toEqual([{ offset: 0, length: 0, done: true }]);
  });

  it('walks a blob in order and ends exactly once', () => {
    const chunks = chunksOf(BLOB_CHUNK_BYTES * 2 + 17);
    expect(chunks).toEqual([
      { offset: 0, length: BLOB_CHUNK_BYTES, done: false },
      { offset: BLOB_CHUNK_BYTES, length: BLOB_CHUNK_BYTES, done: false },
      { offset: BLOB_CHUNK_BYTES * 2, length: 17, done: true },
    ]);
    expect(chunks.filter((c) => c.done)).toHaveLength(1);
    expect(chunksOf(BLOB_CHUNK_BYTES)).toEqual([{ offset: 0, length: BLOB_CHUNK_BYTES, done: true }]);
  });

  it('answers a resumed request at any offset', () => {
    expect(chunkAt(100, 40, 32)).toEqual({ offset: 40, length: 32, done: false });
    expect(chunkAt(100, 96, 32)).toEqual({ offset: 96, length: 4, done: true });
  });

  it('refuses an offset past the end and a nonsense request', () => {
    expect(chunkAt(100, 100)).toBeUndefined();
    expect(chunkAt(100, 101)).toBeUndefined();
    expect(chunkAt(-1, 0)).toBeUndefined();
    expect(chunkAt(100, -1)).toBeUndefined();
    expect(chunkAt(100, 1.5)).toBeUndefined();
    expect(chunkAt(100, 0, 0)).toBeUndefined();
  });

  it('caps a blob at the size the tool-image store itself allows', () => {
    expect(BLOB_MAX_BYTES).toBe(8 * 1024 * 1024);
  });
});
