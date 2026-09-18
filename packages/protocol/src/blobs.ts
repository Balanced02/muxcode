// Blob refs: how the full bytes behind a trimmed item or a tool screenshot are named and fetched (docs/REMOTE.md §2.4 step 5). Pure TS.
//
// A ref is content-addressed — `muxblob://<sha256>` — so the phone caches it forever with no revalidation, and a screenshot that
// appears in twenty transcripts is fetched once. Nothing here hashes anything: the host side already has the digest (a tool image's
// file name IS its sha256, sessions/toolImages.ts), and hashing belongs to the side that holds the bytes.

export const BLOB_SCHEME = 'muxblob';

/** One chunk of a blob. The listener's frame cap is 160 KB, so 64 KB of base64 plus an envelope fits with room to spare. */
export const BLOB_CHUNK_BYTES = 64 * 1024;

/** Refuse above this: ToolImageStore's own TOOL_IMAGE_MAX_BYTES (apps/desktop/src/main/sessions/toolImages.ts). */
export const BLOB_MAX_BYTES = 8 * 1024 * 1024;

/** Tool screenshots are downscaled before they are chunked (Electron nativeImage, JPEG). */
export const BLOB_THUMBNAIL_MAX_PX = 1024;
export const BLOB_THUMBNAIL_QUALITY = 70;

const SHA256_HEX = /^[0-9a-f]{64}$/;
const BLOB_REF = /^muxblob:\/\/([0-9a-f]{64})$/;

/**
 * `muxcode-image://tool/<sha256>.<ext>` as ToolImageStore writes it. The scheme and the shape are restated here rather than imported
 * because that module is node code (node:crypto, node:fs) and this package must stay pure. That is one duplication, so the desktop
 * side owes it an assertion against TOOL_IMAGE_SCHEME and the store's own NAME_RE when the blob server lands.
 */
const TOOL_IMAGE_SRC = /^muxcode-image:\/\/tool\/([0-9a-f]{64})\.(?:png|jpg|gif|webp)$/;

/** The ref for a content digest. Throws on anything that is not a lower-case sha256 hex string, because a ref is a promise to serve. */
export function blobRef(sha256: string): string {
  if (!SHA256_HEX.test(sha256)) throw new Error('A blob ref needs a sha256 hex digest');
  return `${BLOB_SCHEME}://${sha256}`;
}

/** The digest inside a ref, or undefined when it is not a ref this build serves. */
export function parseBlobRef(ref: unknown): { sha256: string } | undefined {
  if (typeof ref !== 'string') return undefined;
  const m = BLOB_REF.exec(ref);
  return m ? { sha256: m[1]! } : undefined;
}

export function isBlobRef(v: unknown): boolean {
  return parseBlobRef(v) !== undefined;
}

/**
 * The ref for a tool-result image URL, or undefined for anything else (a mock's `data:` URL, a missing file, a scheme we do not
 * serve). Pure string work: the digest is already in the name, so no bytes are read to rewrite a transcript for the wire.
 */
export function toBlobRef(src: unknown): string | undefined {
  if (typeof src !== 'string') return undefined;
  const m = TOOL_IMAGE_SRC.exec(src);
  return m ? `${BLOB_SCHEME}://${m[1]!}` : undefined;
}

export interface BlobChunk {
  offset: number;
  length: number;
  /** True when this chunk ends the blob, so the phone can assemble without knowing the chunk size. */
  done: boolean;
}

/**
 * The chunk to send for a `blobreq` at `offset`, or undefined when the offset is past the end (or the request is nonsense). A blob of
 * length 0 has exactly one chunk, so a `done` frame always arrives and the phone never waits for one.
 */
export function chunkAt(total: number, offset: number, chunk: number = BLOB_CHUNK_BYTES): BlobChunk | undefined {
  if (!Number.isInteger(total) || total < 0 || !Number.isInteger(offset) || offset < 0 || chunk < 1) return undefined;
  if (offset > total || (offset === total && total > 0)) return undefined;
  const length = Math.min(chunk, total - offset);
  return { offset, length, done: offset + length >= total };
}

/** Every chunk of a blob, in order. */
export function chunksOf(total: number, chunk: number = BLOB_CHUNK_BYTES): BlobChunk[] {
  const out: BlobChunk[] = [];
  let offset = 0;
  for (;;) {
    const next = chunkAt(total, offset, chunk);
    if (!next) break;
    out.push(next);
    if (next.done) break;
    offset += next.length;
  }
  return out;
}
