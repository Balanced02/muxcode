// Attachments with no path on disk (ARCHITECTURE §4 `conversations.saveAttachment`): an image dragged out of a web page, a pasted
// screenshot. Each is written once into an app-owned folder, <home>/.muxcode/attachments/<conversationId>/, as
// `<content hash>-<sanitised name>` (shared/attachments), and the composer attaches that absolute path like a file dropped from Finder.
//
// The folder is MuxCode's own: nothing here reads or writes anywhere else, whatever the renderer sends. A conversation id that is not
// a plain path segment is refused, the name is reduced to a safe basename, and the final path is checked to sit directly inside the
// conversation's folder. A symlink where a folder should be is refused rather than followed.

import { createHash, randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { ATTACHMENT_HASH_CHARS, MAX_ATTACHMENT_BYTES, attachmentFileName, attachmentTooLargeMessage } from '@shared/attachments';

export interface AttachmentStoreOptions {
  /** <home>/.muxcode/attachments (services.ts); tests pass a temp dir under MUXCODE_HOME. */
  dir: string;
  /** Cap in bytes (default MAX_ATTACHMENT_BYTES, 25 MB). */
  maxBytes?: number;
}

/** A conversation id is used as one path segment: ConversationStore ids are UUIDs, and nothing else may name a folder. */
const CONVERSATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MAX_NAME_CHARS = 1024;
const MAX_TYPE_CHARS = 255;

function bytesOf(data: unknown): Uint8Array | undefined {
  if (data instanceof Uint8Array) return data;   // what Electron's structured clone delivers (a Buffer is one too)
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return undefined;
}

export class AttachmentStore {
  readonly dir: string;
  private readonly maxBytes: number;

  constructor(o: AttachmentStoreOptions) {
    this.dir = path.resolve(o.dir);
    this.maxBytes = o.maxBytes ?? MAX_ATTACHMENT_BYTES;
  }

  /** The conversation's folder (not created). Throws for an id that is not a plain path segment. */
  folderFor(conversationId: unknown): string {
    if (typeof conversationId !== 'string' || !CONVERSATION_ID_RE.test(conversationId)) throw new Error('Unknown session');
    const folder = path.join(this.dir, conversationId);
    if (path.dirname(folder) !== this.dir) throw new Error('Unknown session');
    return folder;
  }

  /**
   * Writes the upload and returns its absolute path. The same content in the same conversation returns the file already there (whatever
   * it was called then). Refuses more than `maxBytes` with attachmentTooLargeMessage, and anything that is not `{ name, type, data }`.
   */
  async save(conversationId: string, upload: unknown): Promise<string> {
    const u = (typeof upload === 'object' && upload !== null ? upload : {}) as { name?: unknown; type?: unknown; data?: unknown };
    const data = bytesOf(u.data);
    if (!data) throw new Error('Nothing to attach');
    const name = typeof u.name === 'string' ? u.name.slice(0, MAX_NAME_CHARS) : '';
    const type = typeof u.type === 'string' ? u.type.slice(0, MAX_TYPE_CHARS) : '';
    if (data.byteLength > this.maxBytes) throw new Error(attachmentTooLargeMessage(name, data.byteLength));

    const folder = this.folderFor(conversationId);
    await this.ensureFolder(this.dir);
    await this.ensureFolder(folder);

    const hash = createHash('sha256').update(data).digest('hex');
    const prefix = `${hash.slice(0, ATTACHMENT_HASH_CHARS)}-`;
    const existing = await this.existing(folder, prefix, data.byteLength);
    if (existing) return existing;

    const file = path.join(folder, attachmentFileName(hash, name, type));
    if (path.dirname(file) !== folder) throw new Error('Refusing to write outside the attachments folder');
    // Written to a temp name and renamed, so a half-written file is never attached; `wx` never follows a planted link.
    const tmp = path.join(folder, `.${prefix}${randomBytes(6).toString('hex')}.tmp`);
    try {
      await fsp.writeFile(tmp, data, { flag: 'wx', mode: 0o600 });
      await fsp.rename(tmp, file);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
    return file;
  }

  /** Deletes a conversation's attachments (conversations.remove with its transcripts). Missing is fine. */
  async removeConversation(conversationId: string): Promise<void> {
    const folder = this.folderFor(conversationId);
    // fs.rm never follows a symlink it is handed: a link in place of the folder is unlinked, not its target emptied.
    await fsp.rm(folder, { recursive: true, force: true });
  }

  private async ensureFolder(dir: string): Promise<void> {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const st = await fsp.lstat(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('The attachments folder is not a folder');
  }

  /** A file of this content already in the folder: its hash prefix and its size match. */
  private async existing(folder: string, prefix: string, size: number): Promise<string | undefined> {
    const names = await fsp.readdir(folder).catch(() => [] as string[]);
    for (const n of names.sort()) {
      if (!n.startsWith(prefix)) continue;
      const file = path.join(folder, n);
      const st = await fsp.lstat(file).catch(() => undefined);
      if (st?.isFile() && st.size === size) return file;
    }
    return undefined;
  }
}
