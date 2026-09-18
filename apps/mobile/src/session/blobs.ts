// Turning a `muxblob://` ref into something React Native's <Image> will load (docs/REMOTE.md §2.4 step 5).
//
// The Mac rewrites every `ToolResultImage.src` from its content-addressed `muxcode-image://` URL to `muxblob://<sha256>` and
// serves the bytes in 64 KB chunks over the encrypted channel. React Native cannot fetch that: there is no URL loader for a
// scheme carried inside a WebSocket. So the phone assembles the chunks itself and hands <Image> a `data:` URI.
//
// A ref is a content hash, so the result is cacheable **for ever, with no revalidation** — the same screenshot in twenty
// transcripts is fetched once — and that is the whole justification for holding decoded images in memory at all.
//
// Pure TypeScript: no React, no React Native. `parseBlobRef` comes from @protocol/blobs, because the ref format is the wire
// contract and a regex here would be a second copy of it.

import { parseBlobRef } from '@protocol/blobs';

/** The digest a ref names, or undefined for anything that is not a ref this build serves. */
export function blobDigest(src: unknown): string | undefined {
  return parseBlobRef(src)?.sha256;
}

/**
 * A conservative media type: `type/subtype`, letters, digits and the few punctuation characters RFC 6838 allows, lower-cased.
 * Undefined for anything else — a `;` or a newline in a media type would let a tool result inject parameters, or a second
 * URI, into the `data:` URL this builds.
 */
export function imageMediaType(mediaType: unknown): string | undefined {
  if (typeof mediaType !== 'string') return undefined;
  const value = mediaType.trim().toLowerCase();
  return /^image\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/.test(value) ? value : undefined;
}

/** Base64 as the wire spells it: the standard alphabet with optional padding, and nothing else. */
export function isBase64(bytes: unknown): bytes is string {
  return typeof bytes === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(bytes) && bytes.length % 4 === 0;
}

/**
 * `data:image/png;base64,…` for bytes the phone has assembled, or undefined when either half is not what it claims to be.
 * An unknown media type is refused rather than guessed: <Image> sniffs the bytes anyway, and a guess would put an
 * attacker-chosen string into a URI.
 */
export function dataUri(mediaType: unknown, base64: unknown): string | undefined {
  const type = imageMediaType(mediaType);
  if (type === undefined || !isBase64(base64)) return undefined;
  return `data:${type};base64,${base64}`;
}

/** One blob the phone holds: its bytes, already assembled, and what they are. */
export interface LoadedBlob {
  mediaType: string;
  base64: string;
}

/**
 * The URI for an image in a tool result, given what the phone has already loaded.
 *
 * A `data:` src is passed through — that is what the desktop's mock transcripts carry, and refusing it would make the app
 * untestable against a fake Mac. Anything else (a `muxcode-image://` the Mac failed to rewrite, an `http:` URL a tool
 * invented) returns undefined, so nothing on the phone ever fetches a URL a transcript chose.
 */
export function imageUri(src: unknown, loaded?: LoadedBlob): string | undefined {
  if (typeof src !== 'string') return undefined;
  if (src.startsWith('data:image/')) return src;
  if (blobDigest(src) === undefined) return undefined;
  return loaded ? dataUri(loaded.mediaType, loaded.base64) : undefined;
}

/**
 * A bounded store of decoded images, keyed by digest. Least-recently-used, counted in bytes rather than entries, because one
 * 1024 px screenshot is worth a hundred favicons and an entry count would let a transcript of screenshots exhaust the heap.
 *
 * `BLOB_THUMBNAIL_MAX_PX` caps a served image at about 200 KB of JPEG, so the default budget holds roughly forty of them.
 */
export class BlobCache {
  private readonly entries = new Map<string, LoadedBlob>();
  private bytes = 0;

  constructor(private readonly maxBytes: number = 8 * 1024 * 1024) {}

  get size(): number {
    return this.bytes;
  }

  /** Marks the entry most-recently-used, so a screenshot still on screen is not the one evicted. */
  get(digest: string): LoadedBlob | undefined {
    const found = this.entries.get(digest);
    if (found === undefined) return undefined;
    this.entries.delete(digest);
    this.entries.set(digest, found);
    return found;
  }

  has(digest: string): boolean {
    return this.entries.has(digest);
  }

  set(digest: string, blob: LoadedBlob): void {
    const existing = this.entries.get(digest);
    if (existing) this.bytes -= existing.base64.length;
    this.entries.delete(digest);
    this.entries.set(digest, blob);
    this.bytes += blob.base64.length;
    // A single blob larger than the whole budget would otherwise evict everything and then itself; it is kept, alone.
    for (const [key, value] of this.entries) {
      if (this.bytes <= this.maxBytes || this.entries.size <= 1) break;
      this.entries.delete(key);
      this.bytes -= value.base64.length;
    }
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }
}
