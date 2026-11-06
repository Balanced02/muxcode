// Image blocks for a Grok session/prompt (ARCHITECTURE §5.4c). grok's initialize advertised promptCapabilities.image:false up to 1.0.62 (true on 1.0.77, TF 10.14)
// (TF 10.5) and still accepts inline { type:'image', mimeType, data } blocks. Each image @mention is read here and sent beside
// the original text, so the transcript chips stay. A failure throws before the turn starts. Sync, so GrokDriver.prompt stays sync.

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { attachmentTooLargeMessage, MAX_ATTACHMENT_BYTES } from '@shared/attachments';
import { basename, imageMentions } from '@shared/mentions';

/** ACP content blocks this client sends. `uri` is omitted: the accepted shape is type, mimeType and data. */
export type GrokPromptBlock = { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string };

/** One MIME type per image-mention extension (mentions.ts IMAGE_MENTION_EXTENSIONS). jpg/jpeg and tif/tiff share a type. */
const IMAGE_MIME: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
};

function attachError(label: string, why: string): never {
  throw new Error(`Couldn't attach ${label}: ${why}`);
}

function errnoOf(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' ? e.code : undefined;
}

/** The bytes of one image mention: absolute as given, anything else against the session's cwd. At most MAX_ATTACHMENT_BYTES. */
function readImageBlock(mention: string, cwd: string): GrokPromptBlock {
  const label = basename(mention) || mention;
  const abs = path.isAbsolute(mention) ? mention : path.resolve(cwd, mention);
  const mimeType = IMAGE_MIME[path.extname(mention).slice(1).toLowerCase()];
  if (!mimeType) return attachError(label, "MuxCode doesn't know that image type.");
  let fd: number | undefined;
  try {
    fd = openSync(abs, 'r');
    const st = fstatSync(fd);
    if (!st.isFile()) attachError(label, 'it is not a file.');
    if (st.size === 0) attachError(label, 'the file is empty.');
    if (st.size > MAX_ATTACHMENT_BYTES) attachError(label, attachmentTooLargeMessage(label, st.size));
    // Exactly st.size bytes of the opened inode, so a file swapped for a larger one is not read whole.
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n <= 0) attachError(label, 'the file changed while MuxCode was reading it.');
      off += n;
    }
    return { type: 'image', mimeType, data: buf.toString('base64') };
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("Couldn't attach ")) throw e;
    if (errnoOf(e) === 'ENOENT') return attachError(label, 'the file is not there.');
    return attachError(label, "MuxCode can't read it.");
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* the read's error is the one to report */ }
    }
  }
}

/** The prompt blocks for one user part: the text unchanged, then one image block per image @mention, in mention order. */
export function grokPromptBlocks(text: string, cwd: string): GrokPromptBlock[] {
  return [{ type: 'text', text }, ...imageMentions(text).map((mention) => readImageBlock(mention, cwd))];
}
