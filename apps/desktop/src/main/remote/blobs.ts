// What a `muxblob://` ref resolves to on this Mac (docs/REMOTE.md §2.4 step 5).
//
// A ref is content-addressed, so the phone caches it forever with no revalidation and a screenshot that appears in twenty
// transcripts is fetched once. Two kinds of bytes hide behind one:
//
//   - **Tool images.** `ToolResultImage.src` is rewritten from `muxcode-image://tool/<sha>.<ext>` to `muxblob://<sha>` as the
//     transcript is projected, and this class remembers the original URL as it does the rewriting — so serving the bytes is one
//     `ToolImageStore.fileFor` call and never a guess at the extension.
//   - **Trimmed text.** The projection keeps the full `result.text` / `structured` / `thinking` it cut down. The phone has no way to
//     *ask* for them yet: `projectItem` marks an item `truncated` without putting a ref on it, and the "show the rest" path is
//     Phase 6's. They are held anyway, bounded, so that path is a frame away rather than a re-open of the conversation.
//
// Everything here is per connection and dies with it. Nothing is written to disk and nothing outlives the socket.
//
// **`blobreq` is the one frame that costs the Mac real work.** It is a few dozen bytes on the wire and turns into a file read of up
// to `BLOB_MAX_BYTES`, and a whole image is fetched a 64 KB chunk at a time, so one screenshot is already 128 requests for the same
// bytes. Three bounds sit under `read()`, in the order they bite (REMOTE.md §2.2, "Limits on serving a blob"):
//
//   - a small cache of the bodies most recently read, so those 128 chunks are one read and a phone scrolling back over an image it
//     has seen costs nothing;
//   - a cap on reads in flight, with concurrent requests for the same ref sharing one read, so a burst of refs cannot put an
//     unbounded number of multi-megabyte buffers in memory at once;
//   - a token bucket over cache **misses**, so walking a long transcript of distinct images cannot pin the disk.
//
// Over budget is served as "this connection cannot serve that ref", which is exactly what an unknown ref already is on the wire: the
// phone keeps the trimmed text it has and may ask again. That is deliberate — a refusal needs no new frame, no new close code, and
// tells a phone nothing it can act on differently.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BLOB_MAX_BYTES, blobRef, parseBlobRef, toBlobRef } from '@protocol/blobs';
import { TokenBucket } from '@protocol/session';

/** At most this many trimmed strings are held for one connection, and at most this many bytes in total. */
const MAX_KEPT_ENTRIES = 64;
const MAX_KEPT_BYTES = 4 * 1024 * 1024;

/**
 * The read budget, per connection. Four bodies and 8 MB of them is a screenful of screenshots, which is what a phone actually asks
 * for; the cache is there to collapse chunking and back-scrolling, not to hold a transcript. Two reads at once matches the two
 * sockets a device may hold, and 4 misses a second with a burst of 12 lets a screenful load at once without letting a loop of
 * distinct refs turn one small frame a second into continuous disk I/O.
 */
const MAX_CACHED_BODIES = 4;
const MAX_CACHED_BYTES = 8 * 1024 * 1024;
const MAX_READS_IN_FLIGHT = 2;
const READS_PER_SECOND = 4;
const READ_BURST = 12;

export interface RemoteBlobsOptions {
  /** `services.toolImages.fileFor`. Injected so this class has no dependency on the session graph. */
  toolImageFile(url: string): Promise<string | undefined>;
  now?: () => number;
}

export interface BlobBody {
  mediaType: string;
  bytes: Uint8Array;
}

export class RemoteBlobs {
  /** sha256 -> the `muxcode-image://` URL the projection rewrote. */
  private readonly images = new Map<string, string>();
  /** sha256 -> full text the projection trimmed, oldest first (a Map iterates in insertion order). */
  private readonly kept = new Map<string, string>();
  private keptBytes = 0;
  /** sha256 -> the bytes last read for it, least recently used first. */
  private readonly cache = new Map<string, BlobBody>();
  private cachedBytes = 0;
  /** sha256 -> the read already running for it, so two chunk requests that race cost one read and not two. */
  private readonly reading = new Map<string, Promise<BlobBody | undefined>>();
  private readonly misses: TokenBucket;

  constructor(private readonly o: RemoteBlobsOptions) {
    this.misses = new TokenBucket({ perSecond: READS_PER_SECOND, burst: READ_BURST, now: o.now ?? Date.now });
  }

  /**
   * The `ProjectOptions.imageRef` hook: returns the ref for a tool image and remembers where its bytes are. An image this connection
   * cannot serve returns undefined, and the projection drops it rather than sending the phone a URL only the desktop can load.
   */
  imageRef = (src: string): string | undefined => {
    const ref = toBlobRef(src);
    if (!ref) return undefined;
    const parsed = parseBlobRef(ref);
    if (parsed) this.images.set(parsed.sha256, src);
    return ref;
  };

  /** Holds a string the projection trimmed and returns its ref. Oldest entries are dropped once the budget is spent. */
  keep(value: string): string {
    const sha = createHash('sha256').update(value).digest('hex');
    if (!this.kept.has(sha)) {
      this.kept.set(sha, value);
      this.keptBytes += value.length;
      while (this.kept.size > MAX_KEPT_ENTRIES || this.keptBytes > MAX_KEPT_BYTES) {
        const oldest = this.kept.keys().next();
        if (oldest.done) break;
        this.keptBytes -= this.kept.get(oldest.value)?.length ?? 0;
        this.kept.delete(oldest.value);
      }
    }
    return blobRef(sha);
  }

  /**
   * The bytes behind a ref, or undefined when this connection cannot serve it: an unknown ref, a pruned image, one too large — or
   * one the read budget above refuses, which is indistinguishable on purpose.
   */
  async read(ref: string): Promise<BlobBody | undefined> {
    const parsed = parseBlobRef(ref);
    if (!parsed) return undefined;
    const sha = parsed.sha256;

    // Trimmed text is already in memory and bounded by `MAX_KEPT_BYTES`; there is nothing to meter.
    const text = this.kept.get(sha);
    if (text !== undefined) return { mediaType: 'text/plain; charset=utf-8', bytes: new TextEncoder().encode(text) };

    const cached = this.cache.get(sha);
    if (cached) {
      // Re-inserted so the map's insertion order is a least-recently-used order: the image being chunked now is the last to go.
      this.cache.delete(sha);
      this.cache.set(sha, cached);
      return cached;
    }

    const src = this.images.get(sha);
    if (src === undefined) return undefined;
    const already = this.reading.get(sha);
    if (already) return already;
    if (this.reading.size >= MAX_READS_IN_FLIGHT) return undefined;
    if (!this.misses.take()) return undefined;

    const work = this.load(src, sha).finally(() => void this.reading.delete(sha));
    this.reading.set(sha, work);
    return work;
  }

  clear(): void {
    this.images.clear();
    this.kept.clear();
    this.keptBytes = 0;
    this.cache.clear();
    this.cachedBytes = 0;
    this.reading.clear();
  }

  private async load(src: string, sha: string): Promise<BlobBody | undefined> {
    const file = await this.o.toolImageFile(src);
    if (!file) return undefined;
    const bytes = await readFile(file).catch(() => undefined);
    // Refused above TOOL_IMAGE_MAX_BYTES, which is what `BLOB_MAX_BYTES` restates for the wire.
    if (!bytes || bytes.length > BLOB_MAX_BYTES) return undefined;
    const body: BlobBody = { mediaType: mediaTypeOf(src), bytes: new Uint8Array(bytes) };
    this.cache.set(sha, body);
    this.cachedBytes += body.bytes.length;
    while (this.cache.size > MAX_CACHED_BODIES || this.cachedBytes > MAX_CACHED_BYTES) {
      const oldest = this.cache.keys().next();
      if (oldest.done || oldest.value === sha) break;   // never evict the body being returned: the next chunk would re-read it
      this.cachedBytes -= this.cache.get(oldest.value)?.bytes.length ?? 0;
      this.cache.delete(oldest.value);
    }
    return body;
  }
}

function mediaTypeOf(src: string): string {
  if (src.endsWith('.png')) return 'image/png';
  if (src.endsWith('.jpg')) return 'image/jpeg';
  if (src.endsWith('.gif')) return 'image/gif';
  if (src.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}
