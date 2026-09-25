// Follows a Claude Code transcript while an interactive session appends to it (docs/ARCHITECTURE.md §5.9, TF 3.1, TF 4.2).
// Read-only. Watches the transcript's project dir and the session's `<sid>/` dir (fs.watch is only a trigger), and polls every
// second as the fallback. Each pass reads the bytes appended since the last offset, splits complete lines on raw bytes (a
// multi-byte character or a record split across writes stays in the remainder) and hands every JSON object to `onRecord`.
// A new inode, a smaller size or changed bytes just before the offset (rewritten in place) restart the file at 0.
// Covers `<sid>.jsonl` and `<sid>/subagents/**/*.jsonl`: most limit records live in subagent transcripts (TF 4.2).

import fs, { promises as fsp } from 'node:fs';
import path from 'node:path';

export const TAIL_POLL_MS = 1000;
const READ_CHUNK = 1024 * 1024;
/** A line longer than this is dropped (the reader resyncs at the next newline) so a runaway write cannot hold unbounded memory. */
export const TAIL_MAX_LINE_BYTES = 64 * 1024 * 1024;
const NL = 0x0a;
const CR = 0x0d;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
/** Bytes kept from just before the offset: a file rewritten in place (truncated, then grown past the offset) no longer matches. */
const FINGERPRINT_BYTES = 32;

export interface TranscriptTailOptions {
  /** Absolute `<profile>/projects/<slug>/<sid>.jsonl`; it does not need to exist yet. */
  transcriptPath: string;
  onRecord: (record: Record<string, unknown>, file: string) => void;
  /** Cheap pre-check on the raw line bytes (no CR/LF); lines it rejects are never JSON-parsed. */
  lineFilter?: (line: Buffer) => boolean;
  /** Also follow `<sid>/subagents/**\/*.jsonl` (default true). */
  includeSubagents?: boolean;
  /** Files present at start() are read from their end (default) or from the beginning. Files that appear later are always read whole. */
  fromStart?: boolean;
  pollMs?: number;
}

interface FileState {
  offset: number;
  ino: number;
  parts: Buffer[];        // bytes of an incomplete last line
  partsLen: number;
  skipLine: boolean;      // drop bytes up to the next newline (joined mid-line, or an oversized line)
  fingerprint: Buffer;    // the last bytes before `offset`, as read
}

function freshState(ino: number): FileState {
  return { offset: 0, ino, parts: [], partsLen: 0, skipLine: false, fingerprint: Buffer.alloc(0) };
}

function statFile(file: string): fs.Stats | undefined {
  try {
    const st = fs.statSync(file);
    return st.isFile() ? st : undefined;
  } catch {
    return undefined;
  }
}

async function statFileAsync(file: string): Promise<fs.Stats | undefined> {
  try {
    const st = await fsp.stat(file);
    return st.isFile() ? st : undefined;
  } catch {
    return undefined;
  }
}

/** The bytes just before `offset` (at most FINGERPRINT_BYTES); empty when they cannot be read. */
function bytesBefore(file: string, offset: number): Buffer {
  const n = Math.min(FINGERPRINT_BYTES, offset);
  if (n === 0) return Buffer.alloc(0);
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(n);
    return b.subarray(0, fs.readSync(fd, b, 0, n, offset - n));
  } catch {
    return Buffer.alloc(0);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export class TranscriptTail {
  private readonly files = new Map<string, FileState>();
  private readonly watchers = new Map<string, fs.FSWatcher>();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private again = false;
  private started = false;
  private stopped = false;

  constructor(private readonly o: TranscriptTailOptions) {}

  /** `<profile>/projects/<slug>/<sid>`: tool results and subagent transcripts of the session. */
  get sessionDir(): string {
    return this.o.transcriptPath.replace(/\.jsonl$/, '');
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  /** Number of live fs.watch handles (diagnostics and tests). */
  get watcherCount(): number {
    return this.watchers.size;
  }

  /**
   * The byte offset each followed file has been read up to. Taken right after start(), it is where the tail begins in every file
   * present then: a caller that reads history itself (sessions/agentActivity.ts) reads up to there, never past a gap.
   */
  offsets(): Map<string, number> {
    return new Map([...this.files].map(([file, s]) => [file, s.offset]));
  }

  /**
   * Records the starting offsets synchronously, so bytes a process appends right after start() are never mistaken for history.
   * Then starts the watchers and the poll timer.
   */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    for (const file of this.listFilesSync()) {
      const st = statFile(file);
      if (!st) continue;
      const offset = this.o.fromStart ? 0 : st.size;
      const fingerprint = bytesBefore(file, offset);
      // Reading from `offset` starts on a line boundary only when the byte before it is a newline.
      const skipLine = offset > 0 && fingerprint[fingerprint.length - 1] !== NL;
      this.files.set(file, { ...freshState(st.ino), offset, skipLine, fingerprint });
    }
    this.ensureWatchers();
    const pollMs = this.o.pollMs !== undefined && Number.isFinite(this.o.pollMs) && this.o.pollMs > 0 ? this.o.pollMs : TAIL_POLL_MS;
    this.timer = setInterval(() => void this.poll(), pollMs);
    this.timer.unref?.();
    if (this.o.fromStart) void this.poll();
  }

  /** One read pass over every followed file. Calls are serialized; a call during a pass schedules one more pass. */
  poll(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.scan();
        } while (this.again && !this.stopped);
      } catch (err) {
        console.error('[terminal] transcript tail pass failed:', err);
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /** Stops watchers and the timer. Idempotent. Call `await poll()` first to pick up the last appended bytes. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const w of this.watchers.values()) {
      try {
        w.close();
      } catch {
        /* already closed */
      }
    }
    this.watchers.clear();
    this.files.clear();
  }

  // ---- internals ----

  private subagentsDir(): string {
    return path.join(this.sessionDir, 'subagents');
  }

  private listFilesSync(): string[] {
    const out = [this.o.transcriptPath];
    if (this.o.includeSubagents === false) return out;
    try {
      const names = fs.readdirSync(this.subagentsDir(), { recursive: true, encoding: 'utf8' });
      for (const n of names.sort()) if (n.endsWith('.jsonl')) out.push(path.join(this.subagentsDir(), n));
    } catch {
      /* no subagents yet */
    }
    return out;
  }

  private async listFiles(): Promise<string[]> {
    const out = [this.o.transcriptPath];
    if (this.o.includeSubagents === false) return out;
    try {
      const names = await fsp.readdir(this.subagentsDir(), { recursive: true, encoding: 'utf8' });
      for (const n of names.sort()) if (n.endsWith('.jsonl')) out.push(path.join(this.subagentsDir(), n));
    } catch {
      /* no subagents yet */
    }
    return out;
  }

  private ensureWatchers(): void {
    this.watch(path.dirname(this.o.transcriptPath), false);
    if (this.o.includeSubagents !== false) this.watch(this.sessionDir, true);
  }

  private watch(dir: string, recursive: boolean): void {
    if (this.stopped || this.watchers.has(dir)) return;
    try {
      const w = fs.watch(dir, { recursive, persistent: false }, () => void this.poll());
      w.on('error', () => {
        try {
          w.close();
        } catch {
          /* ignore */
        }
        if (this.watchers.get(dir) === w) this.watchers.delete(dir);   // retried on the next pass
      });
      this.watchers.set(dir, w);
    } catch {
      // The dir does not exist yet (new session) or watching is unavailable: polling covers it, and the next pass retries.
    }
  }

  private async scan(): Promise<void> {
    this.ensureWatchers();
    const listed = await this.listFiles();
    for (const file of this.files.keys()) if (!listed.includes(file)) listed.push(file);
    for (const file of listed) {
      if (this.stopped) return;
      await this.readAppended(file);
    }
  }

  private async readAppended(file: string): Promise<void> {
    const st = await statFileAsync(file);
    let s = this.files.get(file);
    if (!st) {
      if (s) this.files.delete(file);
      return;
    }
    if (!s) {
      s = freshState(st.ino);   // appeared after start: read it whole
      this.files.set(file, s);
    } else if (st.ino !== s.ino || st.size < s.offset) {
      // Replaced (atomic rewrite) or truncated: start over. Callers dedupe records they have already seen.
      Object.assign(s, freshState(st.ino));
    }
    if (st.size === s.offset) return;

    let fh: fsp.FileHandle | undefined;
    try {
      fh = await fsp.open(file, 'r');
      if (s.offset > 0 && s.fingerprint.length > 0) {
        // Truncated and grown past the offset between two passes (same inode, larger size): the bytes before the offset changed.
        const check = Buffer.alloc(s.fingerprint.length);
        const { bytesRead } = await fh.read(check, 0, check.length, s.offset - check.length);
        if (bytesRead !== check.length || !check.equals(s.fingerprint)) Object.assign(s, freshState(st.ino));
      }
      const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, Math.max(1, st.size - s.offset)));
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, s.offset);
        if (bytesRead === 0 || this.stopped) break;
        const chunk = buf.subarray(0, bytesRead);
        s.offset += bytesRead;
        s.fingerprint = chunk.length >= FINGERPRINT_BYTES
          ? Buffer.from(chunk.subarray(chunk.length - FINGERPRINT_BYTES))
          : Buffer.concat([s.fingerprint, chunk]).subarray(-FINGERPRINT_BYTES);
        this.consume(s, chunk, file);
      }
    } catch {
      /* vanished or unreadable mid-read: the next pass retries from the saved offset */
    } finally {
      await fh?.close().catch(() => undefined);
    }
  }

  private consume(s: FileState, chunk: Buffer, file: string): void {
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(NL, start);
      if (nl === -1) break;
      let line = chunk.subarray(start, nl);
      if (s.partsLen > 0) {
        line = Buffer.concat([...s.parts, line], s.partsLen + line.length);
        s.parts = [];
        s.partsLen = 0;
      }
      start = nl + 1;
      if (s.skipLine) {
        s.skipLine = false;
        continue;
      }
      this.handleLine(line, file);
    }
    if (start >= chunk.length) return;
    const rest = chunk.subarray(start);
    if (s.skipLine) return;   // still inside a dropped line
    if (s.partsLen + rest.length > TAIL_MAX_LINE_BYTES) {
      s.parts = [];
      s.partsLen = 0;
      s.skipLine = true;
      return;
    }
    s.parts.push(Buffer.from(rest));   // copy: the read buffer is reused
    s.partsLen += rest.length;
  }

  private handleLine(raw: Buffer, file: string): void {
    let line = raw.length > 0 && raw[raw.length - 1] === CR ? raw.subarray(0, raw.length - 1) : raw;
    if (line.subarray(0, BOM.length).equals(BOM)) line = line.subarray(BOM.length);
    if (line.length === 0) return;
    if (this.o.lineFilter && !this.o.lineFilter(line)) return;
    let record: unknown;
    try {
      record = JSON.parse(line.toString('utf8'));
    } catch {
      return;
    }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) return;
    try {
      this.o.onRecord(record as Record<string, unknown>, file);
    } catch (err) {
      console.error('[terminal] transcript record handler failed:', err);
    }
  }
}
