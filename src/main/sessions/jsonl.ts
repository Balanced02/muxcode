// Streaming JSONL helpers for Claude Code transcripts (docs/ARCHITECTURE.md §5.8, TF 3.1, TF 3.2).
// Read-only. Transcripts can be 100+ MB, so nothing here loads a whole file unless the caller asks for every record.

import { createReadStream, promises as fsp } from 'node:fs';

const NL = 0x0a;
const CHUNK = 64 * 1024;
/** readHeadTail: head lines longer than this are skipped (still counted) so one pasted image cannot balloon memory. */
export const HEAD_MAX_LINE_BYTES = 4 * 1024 * 1024;
/**
 * readHeadTail: the head scan stops after this many bytes even when fewer than `headLines` lines were found, so a transcript made
 * of a few huge lines (pasted images) is not read in full. Real 40-line heads measured p99 1.3 MB, max 3.7 MB.
 */
export const HEAD_MAX_SCAN_BYTES = 8 * 1024 * 1024;

/** Title and first-prompt length caps (single line, code points). */
export const TITLE_MAX_CHARS = 120;
export const FIRST_PROMPT_MAX_CHARS = 200;

/** Parses one line. Blank, invalid, partial and non-object lines give undefined. */
function parseLine(buf: Buffer, first: boolean): any {
  let text = buf.toString('utf8');
  if (first && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.endsWith('\r')) text = text.slice(0, -1);
  if (!text.trim()) return undefined;
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every record of a JSONL file, streamed. Tolerates blank lines, invalid lines and a partial last line (all skipped).
 * `limitBytes` reads only the first N bytes (a line cut by the limit is dropped).
 */
export async function readJsonlRecords(path: string, o?: { limitBytes?: number }): Promise<any[]> {
  const limit = o?.limitBytes;
  if (limit !== undefined && !(limit > 0)) return [];
  const stream = createReadStream(path, limit !== undefined ? { start: 0, end: Math.max(1, Math.floor(limit)) - 1 } : {});
  const out: any[] = [];
  let pending: Buffer[] = [];
  let first = true;
  const emit = (line: Buffer): void => {
    const rec = parseLine(line, first);
    first = false;
    if (rec !== undefined) out.push(rec);
  };
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let start = 0;
    let nl: number;
    while ((nl = chunk.indexOf(NL, start)) !== -1) {
      const part = chunk.subarray(start, nl);
      emit(pending.length ? Buffer.concat([...pending, part]) : part);
      pending = [];
      start = nl + 1;
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  }
  if (pending.length) emit(Buffer.concat(pending));   // unterminated last line: kept only if it parses
  return out;
}

async function readAt(fh: fsp.FileHandle, buf: Buffer, position: number): Promise<number> {
  let filled = 0;
  while (filled < buf.length) {
    const { bytesRead } = await fh.read(buf, filled, buf.length - filled, position + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return filled;
}

/**
 * The first `headLines` lines and the complete lines inside the last `tailBytes` bytes, parsed, through one fd.
 * Never reads the middle of the file. Invalid/partial lines are skipped (a head line still counts toward `headLines`).
 * When the file is shorter than `tailBytes` the tail holds every record, so head and tail may overlap.
 */
export async function readHeadTail(path: string, headLines: number, tailBytes: number): Promise<{ head: any[]; tail: any[] }> {
  const fh = await fsp.open(path, 'r');
  try {
    const { size } = await fh.stat();
    const head: any[] = [];
    const tail: any[] = [];

    // ---- head: scan forward chunk by chunk until enough lines ----
    if (headLines > 0 && size > 0) {
      const buf = Buffer.allocUnsafe(CHUNK);
      let pending: Buffer[] = [];
      let pendingLen = 0;
      let skipping = false;           // inside an over-long line
      let lines = 0;
      let pos = 0;
      const finish = (part: Buffer): void => {
        if (!skipping && pendingLen + part.length <= HEAD_MAX_LINE_BYTES) {
          const rec = parseLine(pending.length ? Buffer.concat([...pending, part]) : part, lines === 0);
          if (rec !== undefined) head.push(rec);
        }
        lines++;
        pending = [];
        pendingLen = 0;
        skipping = false;
      };
      while (lines < headLines && pos < size && pos < HEAD_MAX_SCAN_BYTES) {
        const n = await readAt(fh, buf.length > size - pos ? buf.subarray(0, size - pos) : buf, pos);
        if (n === 0) break;
        pos += n;
        const chunk = buf.subarray(0, n);
        let start = 0;
        let nl: number;
        while (lines < headLines && (nl = chunk.indexOf(NL, start)) !== -1) {
          finish(chunk.subarray(start, nl));   // parsed synchronously, before `buf` is reused
          start = nl + 1;
        }
        if (lines >= headLines) break;
        if (start < n && !skipping) {
          pendingLen += n - start;
          if (pendingLen > HEAD_MAX_LINE_BYTES) {
            skipping = true;
            pending = [];
            pendingLen = 0;
          } else {
            pending.push(Buffer.from(chunk.subarray(start)));   // copy: `buf` is reused
          }
        }
      }
      if (lines < headLines && pos >= size && (pending.length || skipping)) finish(Buffer.alloc(0));
    }

    // ---- tail: one read of the last tailBytes (+1 to know whether the window starts on a line boundary) ----
    if (tailBytes > 0 && size > 0) {
      const start = Math.max(0, size - Math.floor(tailBytes));
      const from = start > 0 ? start - 1 : 0;
      const buf = Buffer.allocUnsafe(size - from);
      const n = await readAt(fh, buf, from);
      const data = buf.subarray(0, n);
      let begin = 0;
      if (start > 0) {
        // data[0] is the byte before the window. If it is a newline the window starts a line; else drop the partial first line.
        const nl = data[0] === NL ? 0 : data.indexOf(NL, 1);
        begin = nl === -1 ? data.length : nl + 1;
      }
      let lineStart = begin;
      let nl: number;
      while ((nl = data.indexOf(NL, lineStart)) !== -1) {
        const rec = parseLine(data.subarray(lineStart, nl), lineStart === 0);
        if (rec !== undefined) tail.push(rec);
        lineStart = nl + 1;
      }
      if (lineStart < data.length) {
        const rec = parseLine(data.subarray(lineStart), lineStart === 0);
        if (rec !== undefined) tail.push(rec);
      }
    }
    return { head, tail };
  } finally {
    await fh.close();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// titles

/** Collapses whitespace to single spaces and cuts to `max` code points (an ellipsis marks the cut). '' when empty. */
export function singleLine(text: string, max: number): string {
  const s = text.replace(/\s+/g, ' ').trim();
  const cps = Array.from(s);
  if (cps.length <= max) return s;
  return `${cps.slice(0, Math.max(0, max - 1)).join('').trimEnd()}…`;
}

// Wrappers the CLI puts around slash commands, local command output, `!` shell input and background-task notifications (TF 3.1 chain records).
const WRAPPER_RE = /^<(command-name|command-message|command-args|command-contents|local-command-[a-z]+|bash-[a-z]+|user-memory-input|task-notification)>/;
const SYSTEM_REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const SYNTHETIC_PROMPTS = new Set(['Continue from where you left off.']);
// A raw slash command as stored in `last-prompt.lastPrompt` ("/model opus", "/clear"); a path like "/Users/alex/x" does not match.
const SLASH_COMMAND_RE = /^\/[A-Za-z][\w:.-]*(?:\s|$)/;

/** Human prompt text of a typed string, or undefined for command wrappers, interruptions and synthetic prompts. */
function humanText(raw: string): string | undefined {
  const text = raw.replace(SYSTEM_REMINDER_RE, '').trim();
  if (!text) return undefined;
  if (WRAPPER_RE.test(text)) return undefined;
  if (text.startsWith('[Request interrupted by user')) return undefined;
  if (SYNTHETIC_PROMPTS.has(text)) return undefined;
  return text;
}

/**
 * Text a human typed in a `user` chain record, or undefined for meta records, sidechains, compaction summaries,
 * tool-result-only records, image-only records, command wrappers and records whose `origin.kind` is not `human`
 * (`task-notification`, `peer`, `auto-continuation`: written by the CLI, not typed).
 */
export function humanPromptText(record: any): string | undefined {
  if (!record || typeof record !== 'object' || record.type !== 'user') return undefined;
  if (record.isMeta || record.isSidechain || record.isCompactSummary || record.isVisibleInTranscriptOnly) return undefined;
  if (record.toolUseResult !== undefined) return undefined;
  const originKind = record.origin?.kind;
  if (typeof originKind === 'string' && originKind !== 'human') return undefined;
  const content = record.message?.content;
  if (typeof content === 'string') return humanText(content);
  if (!Array.isArray(content)) return undefined;
  const texts: string[] = [];
  for (const block of content) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      const t = humanText(block.text);
      if (t) texts.push(t);
    }
  }
  return texts.length ? texts.join(' ') : undefined;
}

function lastOf(head: any[], tail: any[], pick: (r: any) => string | undefined): string {
  for (const list of [tail, head]) {
    for (let i = list.length - 1; i >= 0; i--) {
      const v = pick(list[i]);
      if (v) return v;
    }
  }
  return '';
}

/** First human prompt (head first, then tail), single line, FIRST_PROMPT_MAX_CHARS. '' when none. */
export function extractFirstPrompt(head: any[], tail: any[]): string {
  for (const list of [head, tail]) {
    for (const r of list) {
      const t = humanPromptText(r);
      const s = t ? singleLine(t, FIRST_PROMPT_MAX_CHARS) : '';
      if (s) return s;
    }
  }
  return '';
}

/**
 * Session title: newest `custom-title` > newest `ai-title` > newest `last-prompt` (not a slash command or wrapper) > first human text.
 * Single line, at most TITLE_MAX_CHARS code points. '' when nothing usable is found.
 */
export function extractTitle(head: any[], tail: any[]): string {
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? singleLine(v, TITLE_MAX_CHARS) || undefined : undefined);
  const custom = lastOf(head, tail, (r) => (r?.type === 'custom-title' ? str(r.customTitle) : undefined));
  if (custom) return custom;
  const ai = lastOf(head, tail, (r) => (r?.type === 'ai-title' ? str(r.aiTitle) : undefined));
  if (ai) return ai;
  const prompt = lastOf(head, tail, (r) => {
    if (r?.type !== 'last-prompt' || typeof r.lastPrompt !== 'string') return undefined;
    if (SLASH_COMMAND_RE.test(r.lastPrompt.trim())) return undefined;
    const t = humanText(r.lastPrompt);
    return t ? str(t) : undefined;
  });
  if (prompt) return prompt;
  for (const list of [head, tail]) {
    for (const r of list) {
      const t = humanPromptText(r);
      const s = t ? singleLine(t, TITLE_MAX_CHARS) : '';
      if (s) return s;
    }
  }
  return '';
}

// ---------------------------------------------------------------------------------------------------------------
// slug

/**
 * Claude Code's project dir name for a realpath (TF 3.2): every UTF-16 code unit outside [A-Za-z0-9] becomes '-';
 * longer than 200 -> first 200 + '-' + base-36 |32-bit hash of the ORIGINAL path|.
 */
export function projectSlug(realPath: string): string {
  const s = realPath.replace(/[^a-zA-Z0-9]/g, '-');   // no `u` flag: each surrogate half is replaced separately
  if (s.length <= 200) return s;
  let h = 0;
  for (let i = 0; i < realPath.length; i++) h = ((h << 5) - h + realPath.charCodeAt(i)) | 0;
  return `${s.slice(0, 200)}-${Math.abs(h).toString(36)}`;
}
