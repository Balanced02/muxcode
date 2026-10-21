// Images in tool results (ARCHITECTURE §5.8 "Tool images"): the screenshots of Claude in Chrome (TF 5.13) and other MCP tools. Each image
// is a content-addressed file under <userData>/cache/tool-images, served to the renderer as muxcode-image://tool/<sha256>.<ext>; chat items
// carry that URL, never the base64 (a browsing session takes dozens of screenshots, and history reloads would resend them all). The files
// are written once per content (reloading a transcript finds them again) and the oldest go first when the cache grows past its cap.

import { createHash } from 'node:crypto';
import { createReadStream, promises as fsp } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { ToolResultImage } from '@shared/chat';

export const TOOL_IMAGE_SCHEME = 'muxcode-image';
const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const NAME_RE = /^[0-9a-f]{64}\.(?:png|jpg|gif|webp)$/;
/** One decoded image at most (the CLI compresses MCP images to about 512 KB, TF 5.13); larger ones are not kept. */
export const TOOL_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

export interface ToolImageStoreOptions {
  dir: string;                     // <userData>/cache/tool-images
  maxBytes?: number;               // prune above this total (default 512 MB) …
  targetBytes?: number;            // … down to this (default 384 MB)
}

export class ToolImageStore {
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly targetBytes: number;
  private readonly known = new Set<string>();
  private readonly writes = new Map<string, Promise<void>>();
  private writtenSincePrune = 0;
  private pruning?: Promise<void>;

  constructor(o: ToolImageStoreOptions) {
    this.dir = o.dir;
    this.maxBytes = o.maxBytes ?? 512 * 1024 * 1024;
    this.targetBytes = Math.min(o.targetBytes ?? 384 * 1024 * 1024, this.maxBytes);
  }

  /** Keeps a base64 image and returns its URL at once (the file is written in the background; `fileFor` waits for it). */
  put(image: { mediaType: string; data: string }): ToolResultImage | undefined {
    const mediaType = typeof image.mediaType === 'string' ? image.mediaType.toLowerCase() : '';
    const ext = EXTENSIONS[mediaType];
    const data = image.data;
    if (!ext || typeof data !== 'string' || data.length === 0 || data.length > Math.ceil(TOOL_IMAGE_MAX_BYTES / 3) * 4) return undefined;
    const name = toolImageName(ext, data);
    if (!this.known.has(name) && !this.writes.has(name)) {
      const write = this.write(name, data).catch((err: unknown) => console.warn('[tool-images] could not save an image', err));
      this.writes.set(name, write.finally(() => this.writes.delete(name)));
    }
    return { src: `${TOOL_IMAGE_SCHEME}://tool/${name}`, mediaType };
  }

  /** The file behind a muxcode-image URL, once written; undefined for any other URL or a missing file. */
  async fileFor(url: string): Promise<string | undefined> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return undefined;
    }
    const name = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
    if (u.protocol !== `${TOOL_IMAGE_SCHEME}:` || u.hostname !== 'tool' || !NAME_RE.test(name)) return undefined;
    await this.writes.get(name);
    const file = path.join(this.dir, name);
    const ok = await fsp.stat(file).then((st) => st.isFile(), () => false);
    if (!ok) {
      this.known.delete(name);
      return undefined;
    }
    return file;
  }

  /**
   * Deletes the images the given transcripts carried (§5.8 "Removing a session"): called with a removal's planned paths just before they
   * are unlinked, so a deleted session's screenshots do not wait for the size cap. A directory is walked for its `.jsonl` files (the
   * `<sid>/` sidecar holds the subagents' transcripts); symlinks are never followed. The cache is derived from transcripts, so an image
   * another session also carries is simply written again the next time that session loads. Never throws.
   */
  async forgetFrom(paths: readonly string[]): Promise<number> {
    const names = new Set<string>();
    for (const file of await jsonlFilesUnder(paths)) await collectImageNames(file, names).catch(() => undefined);
    let removed = 0;
    for (const name of names) {
      await this.writes.get(name);
      this.known.delete(name);
      const ok = await fsp.rm(path.join(this.dir, name)).then(() => true, () => false);
      if (ok) removed++;
    }
    return removed;
  }

  /** Deletes the least recently written images while the cache is over its cap. */
  prune(): Promise<void> {
    this.pruning ??= this.pruneNow().catch(() => undefined).finally(() => { this.pruning = undefined; });
    return this.pruning;
  }

  private async write(name: string, data: string): Promise<void> {
    const file = path.join(this.dir, name);
    const exists = await fsp.stat(file).then((st) => st.isFile(), () => false);
    if (!exists) {
      await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length === 0 || bytes.length > TOOL_IMAGE_MAX_BYTES) return;
      const tmp = `${file}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, bytes, { mode: 0o600 });
      await fsp.rename(tmp, file);
      this.writtenSincePrune += bytes.length;
      if (this.writtenSincePrune > (this.maxBytes - this.targetBytes) / 2) {
        this.writtenSincePrune = 0;
        void this.prune();
      }
    }
    this.known.add(name);
  }

  private async pruneNow(): Promise<void> {
    const names = await fsp.readdir(this.dir).catch(() => [] as string[]);
    const files: { name: string; size: number; mtimeMs: number }[] = [];
    for (const name of names) {
      if (!NAME_RE.test(name)) continue;
      const st = await fsp.stat(path.join(this.dir, name)).catch(() => undefined);
      if (st?.isFile()) files.push({ name, size: st.size, mtimeMs: st.mtimeMs });
    }
    let total = files.reduce((n, f) => n + f.size, 0);
    if (total <= this.maxBytes) return;
    for (const f of files.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (total <= this.targetBytes) break;
      if (this.writes.has(f.name)) continue;
      await fsp.rm(path.join(this.dir, f.name), { force: true }).catch(() => undefined);
      this.known.delete(f.name);
      total -= f.size;
    }
  }
}

/** The cache file name of one image: the sha256 of its base64 text, so `put` and `forgetFrom` name the same content alike. */
function toolImageName(ext: string, data: string): string {
  return `${createHash('sha256').update(data).digest('hex')}.${ext}`;
}

/** The `.jsonl` files at or under `paths` (a few levels deep: `<sid>/subagents/workflows/wf_<id>/…`), never through a symlink. */
async function jsonlFilesUnder(paths: readonly string[], depth = 5): Promise<string[]> {
  const out: string[] = [];
  const visit = async (p: string, left: number): Promise<void> => {
    const st = await fsp.lstat(p).catch(() => undefined);
    if (!st || st.isSymbolicLink()) return;
    if (st.isFile()) {
      if (/\.jsonl(?:\.superseded-.*)?$/.test(p)) out.push(p);
      return;
    }
    if (!st.isDirectory() || left <= 0) return;
    for (const name of await fsp.readdir(p).catch(() => [] as string[])) await visit(path.join(p, name), left - 1);
  };
  for (const p of paths) await visit(p, depth);
  return out;
}

/**
 * Adds the cache name of every base64 image block in one transcript to `names`. Only lines that mention base64 are parsed, and the walk
 * matches the reducer's test (an `image` block whose `source` is `{ type: 'base64', media_type, data }`) wherever the block sits.
 */
async function collectImageNames(file: string, names: Set<string>): Promise<void> {
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  const walk = (v: unknown, depth: number): void => {
    if (depth > 12 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const src = o.source as Record<string, unknown> | undefined;
    if (o.type === 'image' && src && src.type === 'base64' && typeof src.data === 'string' && typeof src.media_type === 'string') {
      const ext = EXTENSIONS[src.media_type.toLowerCase()];
      if (ext) names.add(toolImageName(ext, src.data));
      return;
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  for await (const line of lines) {
    if (!line.includes('"base64"')) continue;
    try {
      walk(JSON.parse(line), 0);
    } catch {
      /* a torn last line */
    }
  }
}
