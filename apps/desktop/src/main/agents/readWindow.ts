// A Read monitor's lines from disk (ARCHITECTURE §5.8f). When a sub-agent's Read call appears, main reads the same file itself — the
// transcript's result is the CLI's numbered text, capped and often cut — and the monitor shows the lines around the range the call asked
// for, like an editor. Only ever:
//   - inside the conversation's cwd after realpath (a symlink, `..` or an absolute path out of the project is refused);
//   - for a file whose name (before AND after realpath) does not look like a secrets file (secretFiles.ts), checked before it is opened;
//   - for a regular UTF-8 text file of at most READ_MAX_BYTES (no NUL byte, valid UTF-8);
//   - READ_WINDOW_LINES lines of at most READ_LINE_CHARS, and only when those lines hold nothing that looks like a credential.
// Everything else is `{ state: 'hidden', reason }`, and the monitor says why.
//
// Known limit: a hard link inside the project to a secret file outside it passes the path checks (a hard link has no "real" path); the
// content check still hides key material.

import { constants as fsConstants, promises as fsp } from 'node:fs';
import path from 'node:path';
import { READ_LINE_CHARS, readWindowRange, type ReadContent } from '@shared/transcript/agentActivity';
import { resolveInside } from '../files/FileService';
import { containsSecret, isSecretPath } from './secretFiles';

/** A file larger than this is not read ("Too large to show here"). */
export const READ_MAX_BYTES = 4 * 1024 * 1024;
/** The bytes sniffed for a NUL (binary), as FileService.read does. */
const BINARY_SNIFF_BYTES = 8 * 1024;

export interface ReadWindowRequest {
  /** The absolute path the Read named (or one resolved against the agent's cwd). */
  file: string;
  /** The conversation's cwd: the only root lines may come from. */
  root: string;
  /** The Read's first line (1-based), when it asked for a range. */
  startLine?: number;
  /** Default READ_MAX_BYTES. */
  maxBytes?: number;
}

type Hidden = Extract<ReadContent, { state: 'hidden' }>['reason'];
const hidden = (reason: Hidden): ReadContent => ({ state: 'hidden', reason });

/** The Read's window of lines from disk, or why there is none. Never throws. */
export async function readWindow(r: ReadWindowRequest): Promise<ReadContent> {
  const { file, root } = r;
  if (typeof file !== 'string' || file === '' || file.includes('\0') || typeof root !== 'string' || root === '') return hidden('unreadable');
  // 1. The name alone: a secrets file is never opened (nor realpath'd).
  if (isSecretPath(file)) return hidden('secret');
  // 2. Inside the project after realpath.
  let real: string;
  try {
    real = await resolveInside(root, file);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Path is outside the project')) return hidden('outside');
    return hidden(await lexicallyOutside(root, file) ? 'outside' : 'unreadable');
  }
  // 3. The real name: a symlink or a case variant that points at a secrets file.
  if (isSecretPath(real)) return hidden('secret');
  // 4. Open the resolved path itself: O_NOFOLLOW refuses a symlink swapped in since, O_NONBLOCK keeps a FIFO from blocking; the checks
  //    run on the opened handle.
  const maxBytes = r.maxBytes ?? READ_MAX_BYTES;
  let data: Buffer;
  try {
    const fh = await fsp.open(real, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    try {
      const st = await fh.stat();
      if (!st.isFile()) return hidden('unreadable');
      if (st.size > maxBytes) return hidden('large');
      const buf = Buffer.alloc(st.size);
      let got = 0;
      while (got < buf.length) {
        const { bytesRead } = await fh.read(buf, got, buf.length - got, got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      data = buf.subarray(0, got);
    } finally {
      await fh.close();
    }
  } catch {
    return hidden('unreadable');
  }
  // 5. Text only.
  if (data.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return hidden('binary');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return hidden('binary');
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // 6. Lines (a final newline ends the last line; it does not start another).
  const all = text === '' ? [] : text.split(/\r?\n/);
  if (all.length > 0 && all[all.length - 1] === '' && /\n$/.test(text)) all.pop();
  const totalLines = all.length;
  // 7. The window.
  const { first, last } = readWindowRange(r.startLine, totalLines);
  const slice = last >= first ? all.slice(first - 1, last) : [];
  // 8. Nothing that looks like a credential (checked on the whole lines, before they are clipped).
  if (containsSecret(slice.join('\n'))) return hidden('secret');
  let truncated = false;
  const lines = slice.map((l) => {
    const c = clipLine(l);
    if (c !== l) truncated = true;
    return c;
  });
  return { state: 'lines', firstLine: first, lines, totalLines, ...(truncated ? { truncated: true as const } : {}) };
}

function clipLine(line: string): string {
  if (line.length <= READ_LINE_CHARS) return line;
  let end = READ_LINE_CHARS - 1;
  const code = line.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;   // never split a surrogate pair
  return `${line.slice(0, end)}…`;
}

/** A path that could not be resolved (missing, unreadable) but lies outside the root anyway, by its name or the root's realpath. */
async function lexicallyOutside(root: string, file: string): Promise<boolean> {
  const target = path.resolve(root, file);
  const inside = (base: string) => {
    const rel = path.relative(base, target);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  if (inside(path.resolve(root))) return false;
  const realRoot = await fsp.realpath(root).catch(() => undefined);
  return !(realRoot && inside(realRoot));
}
