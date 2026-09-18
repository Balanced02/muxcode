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

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BLOB_MAX_BYTES, blobRef, parseBlobRef, toBlobRef } from '@protocol/blobs';

/** At most this many trimmed strings are held for one connection, and at most this many bytes in total. */
const MAX_KEPT_ENTRIES = 64;
const MAX_KEPT_BYTES = 4 * 1024 * 1024;

export interface RemoteBlobsOptions {
  /** `services.toolImages.fileFor`. Injected so this class has no dependency on the session graph. */
  toolImageFile(url: string): Promise<string | undefined>;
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

  constructor(private readonly o: RemoteBlobsOptions) {}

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

  /** The bytes behind a ref, or undefined when this connection cannot serve it (an unknown ref, a pruned image, one too large). */
  async read(ref: string): Promise<BlobBody | undefined> {
    const parsed = parseBlobRef(ref);
    if (!parsed) return undefined;

    const text = this.kept.get(parsed.sha256);
    if (text !== undefined) return { mediaType: 'text/plain; charset=utf-8', bytes: new TextEncoder().encode(text) };

    const src = this.images.get(parsed.sha256);
    if (src === undefined) return undefined;
    const file = await this.o.toolImageFile(src);
    if (!file) return undefined;
    const bytes = await readFile(file).catch(() => undefined);
    // Refused above TOOL_IMAGE_MAX_BYTES, which is what `BLOB_MAX_BYTES` restates for the wire.
    if (!bytes || bytes.length > BLOB_MAX_BYTES) return undefined;
    return { mediaType: mediaTypeOf(src), bytes: new Uint8Array(bytes) };
  }

  clear(): void {
    this.images.clear();
    this.kept.clear();
    this.keptBytes = 0;
  }
}

function mediaTypeOf(src: string): string {
  if (src.endsWith('.png')) return 'image/png';
  if (src.endsWith('.jpg')) return 'image/jpeg';
  if (src.endsWith('.gif')) return 'image/gif';
  if (src.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}
