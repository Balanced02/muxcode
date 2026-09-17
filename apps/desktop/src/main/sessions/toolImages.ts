// Images in tool results (ARCHITECTURE §5.8 "Tool images"): the screenshots of Claude in Chrome (TF 5.13) and other MCP tools. Each image
// is a content-addressed file under <userData>/cache/tool-images, served to the renderer as muxcode-image://tool/<sha256>.<ext>; chat items
// carry that URL, never the base64 (a browsing session takes dozens of screenshots, and history reloads would resend them all). The files
// are written once per content (reloading a transcript finds them again) and the oldest go first when the cache grows past its cap.

import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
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
    const name = `${createHash('sha256').update(data).digest('hex')}.${ext}`;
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
