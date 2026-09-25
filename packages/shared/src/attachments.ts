// Media attached to a prompt that has no path on disk (ARCHITECTURE §4 `conversations.saveAttachment`): an image dragged out of a web
// page, a file dragged from Chrome's download shelf, a pasted screenshot. Main writes it into an app-owned folder,
// <home>/.muxcode/attachments/<conversationId>/ (home: MUXCODE_HOME, else the user's), and the composer attaches the absolute path
// like any dropped file. Pure TS.
//
// The rules live here, not in main, so the renderer can refuse an oversized file before copying 100 MB over IPC, and the mock and main
// name a file the same way.

import { formatBytes } from './format';
import { basename } from './mentions';

/** The largest attachment main will save: 25 MB. Larger ones are refused with `attachmentTooLargeMessage`. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Hex characters of the content hash that prefix every saved file (64 bits: collisions are not a practical concern here). */
export const ATTACHMENT_HASH_CHARS = 16;
/** The sanitised basename is at most this many UTF-8 bytes (APFS allows 255; the hash prefix and a separator add 17). */
export const ATTACHMENT_NAME_MAX_BYTES = 100;

/** The upload `conversations.saveAttachment` takes. `type` is the File's MIME type ('' when the source did not say). */
export interface AttachmentUpload {
  name: string;
  type: string;
  data: Uint8Array;
}

/** An extension for a nameless or extensionless upload, from its MIME type. */
const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif',
  'image/heic': 'heic', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/markdown': 'md',
  'text/csv': 'csv', 'application/json': 'json',
};

const EXT_MAX = 10;

function utf8Length(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

/** The longest prefix of `s` (whole code points) that fits `maxBytes` of UTF-8. */
function truncateUtf8(s: string, maxBytes: number): string {
  let out = '';
  let used = 0;
  for (const ch of s) {
    const n = utf8Length(ch);
    if (used + n > maxBytes) break;
    out += ch;
    used += n;
  }
  return out;
}

const trimPunctuation = (s: string) => s.replace(/^[.\-_]+/, '').replace(/[.\-_]+$/, '');

/**
 * A safe basename for an upload: the last path segment only (either separator), no control characters, no dot file, no leading dash,
 * letters, digits, `.`, `_` and `-` only (a run of anything else, spaces included, becomes one `-`, so the @-mention needs no quoting),
 * at most ATTACHMENT_NAME_MAX_BYTES of UTF-8, and the extension kept (or taken from the MIME type when the name has none).
 * Never empty: a name with nothing left is "image" or "attachment".
 */
export function sanitizeAttachmentName(name: unknown, type: unknown = ''): string {
  const raw = typeof name === 'string' ? name : '';
  const mime = typeof type === 'string' ? type.toLowerCase().split(';')[0]!.trim() : '';
  let base = (raw.split(/[\\/]/).pop() ?? '').normalize('NFC');
  base = base.replace(/\p{Cc}|\p{Cf}/gu, '');
  const dot = base.lastIndexOf('.');
  let stem = dot > 0 ? base.slice(0, dot) : base;
  let ext = dot > 0 ? base.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  if (!ext || ext.length > EXT_MAX) ext = MIME_EXTENSIONS[mime] ?? '';
  stem = trimPunctuation(stem.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/-{2,}/g, '-'));
  const room = ATTACHMENT_NAME_MAX_BYTES - (ext ? ext.length + 1 : 0);
  stem = trimPunctuation(truncateUtf8(stem, room));
  if (!stem) stem = mime.startsWith('image/') ? 'image' : 'attachment';
  return ext ? `${stem}.${ext}` : stem;
}

/** The file name an upload is saved under: `<first 16 hex of its content hash>-<sanitised name>`. */
export function attachmentFileName(hashHex: string, name: unknown, type: unknown = ''): string {
  return `${hashHex.slice(0, ATTACHMENT_HASH_CHARS).toLowerCase()}-${sanitizeAttachmentName(name, type)}`;
}

/** The error an oversized upload gets, in main and in the composer (which refuses it before copying it over IPC). */
export function attachmentTooLargeMessage(name: unknown, bytes: number): string {
  const label = typeof name === 'string' && name.trim() ? `“${name.trim()}”` : 'This file';
  return `${label} is ${formatBytes(bytes)}. Attachments can be at most ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB.`;
}

/** A file saveAttachment wrote: `…/.muxcode/attachments/<conversationId>/<16 hex>-<name>`. Group 1 is the name after the hash. */
const SAVED_ATTACHMENT_RE = new RegExp(`/\\.muxcode/attachments/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/[0-9a-f]{${ATTACHMENT_HASH_CHARS}}-([^/]+)$`);

/**
 * The name a chip shows for an attachment path: its basename, except that a file saveAttachment wrote drops its content-hash prefix
 * ("…/attachments/<id>/4ff6ab670a58c142-pixel.png" shows as "pixel.png"). Only the label: the path, its tooltip and the @-mention
 * sent to Claude stay whole.
 */
export function attachmentLabel(path: string): string {
  const saved = SAVED_ATTACHMENT_RE.exec(path);
  if (saved) return saved[1]!;
  return basename(path);
}
