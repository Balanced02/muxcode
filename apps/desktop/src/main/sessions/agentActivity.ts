// Live per-agent activity (docs/ARCHITECTURE.md §5.8 background work, conversations.watchAgents / session.agentActivity). Read-only.
//
// While at least one view watches a conversation, this follows its session's sub-agent transcripts — `<sid>/subagents/agent-<id>.jsonl`
// and, for workflow agents, `<sid>/subagents/workflows/<runId>/agent-<id>.jsonl` (TF 5.8) — through TranscriptTail, folds every record
// with the shared reducer (shared/transcript/agentActivity.ts) and emits the conversation's agents as one throttled
// `session.agentActivity` event. It is the only live source for workflow agents (the wire carries prose, up to 10 s stale) and for
// terminal sessions (no frames at all); chat sessions use it too, so every session type gets the same monitors.
//
// Cost model: nothing runs for a conversation nobody watches. The watch is ref-counted (a window and a phone can watch the same
// conversation; each owner's refs are released with it, services.ts releaseOwner), and the last unwatch stops the tail and drops
// the folds. Watching starts from the end of each file, seeded from the AGENT_SEED_BYTES before it in the transcripts touched in the
// last AGENT_SEED_RECENT_MS, so an agent that was already running shows what it is doing at once — without reading histories.

import { EventEmitter } from 'node:events';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { structuredPatch } from 'diff';
import type { MuxEvent } from '@shared/ipc';
import {
  agentActivityView, applyAgentRecord, createAgentActivityFold, type AgentActivity, type AgentActivityFold,
} from '@shared/transcript/agentActivity';
import { replacementDiff, type Hunk, type StringDiff } from '@shared/transcript/tools';
import { TranscriptTail } from '../terminal/transcriptTail';

/** At most one event per conversation this often (≤ 4 a second): the Live graph tweens between them. */
export const AGENT_ACTIVITY_THROTTLE_MS = 250;
/** Bytes of history read from each transcript when a watch starts: those just before where the tail begins in it. */
export const AGENT_SEED_BYTES = 64 * 1024;
/** A transcript untouched for longer is not seeded (its agent finished long ago; the task list says how it ended). */
export const AGENT_SEED_RECENT_MS = 15 * 60_000;
/** Transcripts seeded per watch, newest first. */
export const AGENT_SEED_MAX_FILES = 32;
/** Agents kept and sent per conversation; the least recently active one is dropped past this. */
export const AGENT_ACTIVITY_MAX_AGENTS = 64;
/**
 * The slow clock of a watch: re-derives the time-based state (`thinking` becomes `idle` after AGENT_IDLE_MS with no record, which no
 * record announces) and follows the conversation onto a new transcript when a handoff or a clear started a new segment.
 */
export const AGENT_ACTIVITY_TICK_MS = 5_000;
/** Records held while the seed is read (a burst from a busy workflow); past this the oldest are dropped. */
const MAX_BUFFERED = 10_000;
/** Bytes a seed reads from one transcript at most: AGENT_SEED_BYTES of history plus what was appended while the seed ran. */
const SEED_READ_MAX = 8 * 1024 * 1024;
/** An Edit whose strings together pass this is not line-diffed in main (the preview shows a whole-block replacement). */
const MAX_DIFF_CHARS = 64 * 1024;
/** Myers is O(N·D): bounded so a pathological edit can never stall the main process. */
const MAX_DIFF_EDITS = 400;
const DIFF_TIMEOUT_MS = 40;

const NL = 0x0a;
const CR = 0x0d;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const SIDECHAIN = Buffer.from('"isSidechain":true');
const ATTACHMENT = Buffer.from('"type":"attachment"');
const KEPT_ATTACHMENTS = [Buffer.from('"structured_output"'), Buffer.from('"queued_command"')];

/**
 * The raw-line pre-check TranscriptTail runs before JSON.parse: sub-agent records only (TF 5.8: `isSidechain:true` on every one; the
 * session's own transcript, which the tail also follows, has none), and of their attachments only the two the fold reads — an agent
 * writes a `total_tokens_reminder` after nearly every tool call.
 */
export function isAgentLine(line: Buffer): boolean {
  if (!line.includes(SIDECHAIN)) return false;
  if (!line.includes(ATTACHMENT)) return true;
  return KEPT_ATTACHMENTS.some((k) => line.includes(k));
}

const AGENT_FILE = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The agent a transcript file belongs to: `<sessionDir>/subagents/agent-<agentId>.jsonl`, or a workflow agent's
 * `<sessionDir>/subagents/workflows/<runId>/agent-<agentId>.jsonl`. Undefined for anything else (the session's own transcript,
 * a workflow journal).
 */
export function agentOfFile(sessionDir: string, file: string): { agentId: string; runId?: string } | undefined {
  const m = AGENT_FILE.exec(path.basename(file));
  if (!m) return undefined;
  const subagents = path.join(sessionDir, 'subagents');
  const rel = path.relative(subagents, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  const parts = rel.split(path.sep);
  if (parts.length === 1) return { agentId: m[1]! };
  if (parts.length === 3 && parts[0] === 'workflows' && RUN_ID.test(parts[1]!)) return { agentId: m[1]!, runId: parts[1]! };
  return { agentId: m[1]! };
}

/** The Edit preview's line diff: the renderer's Myers diff, bounded for the main process (and a replacement when it gives up). */
export const mainStringDiff: StringDiff = (oldText, newText) => {
  if (oldText.length + newText.length > MAX_DIFF_CHARS) return replacementDiff(oldText, newText);
  const nl = (t: string) => (t === '' || t.endsWith('\n') ? t : `${t}\n`);
  const a = nl(oldText);
  const b = nl(newText);
  if (a === b) return [];
  const patch = structuredPatch('a', 'b', a, b, undefined, undefined, { context: 3, maxEditLength: MAX_DIFF_EDITS, timeout: DIFF_TIMEOUT_MS });
  if (!patch) return replacementDiff(oldText, newText);
  return patch.hunks.map((h): Hunk => ({ ...h, lines: h.lines.filter((l) => !l.startsWith('\\')) }));
};

export interface AgentActivityWatcherOptions {
  /** The transcript the conversation writes now (its latest segment's), or undefined when it has none yet. */
  transcriptFor(conversationId: string): string | undefined;
  now?: () => number;
  throttleMs?: number;
  seedBytes?: number;
  seedRecentMs?: number;
  tickMs?: number;
  /** TranscriptTail's poll fallback (tests shorten it). */
  pollMs?: number;
  stringDiff?: StringDiff;
}

interface Entry {
  conversationId: string;
  refs: number;
  transcriptPath?: string;
  tail?: TranscriptTail;
  /** Bumped on every (re)start, so records and seeds of a transcript the watch has left are dropped. */
  generation: number;
  folds: Map<string, AgentActivityFold>;
  /** Tail records that arrived while the seed was read; applied after it, in order. */
  buffer?: { record: Record<string, unknown>; file: string }[];
  ready: Promise<void>;
  dirty: boolean;
  timer?: NodeJS.Timeout;
  lastEmit: number;
  /** agentId:state of the last emit, so the slow clock only emits when a time-based state really changed. */
  lastStates: string;
  tick?: NodeJS.Timeout;
}

/**
 * Emits `event` (MuxEvent `session.agentActivity`). One instance per app (services.ts); handlers.ts keeps each owner's refs.
 */
export class AgentActivityWatcher extends EventEmitter {
  private readonly entries = new Map<string, Entry>();
  private disposed = false;

  constructor(private readonly o: AgentActivityWatcherOptions) {
    super();
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  /** How many watches a conversation has (tests and diagnostics). */
  refs(conversationId: string): number {
    return this.entries.get(conversationId)?.refs ?? 0;
  }

  /**
   * Takes one watch (synchronously, before anything is read) and resolves with the agents once the seed has been read. The first
   * watch of a conversation starts the tail; later ones share it.
   */
  async watch(conversationId: string): Promise<AgentActivity[]> {
    if (this.disposed) return [];
    let entry = this.entries.get(conversationId);
    if (!entry) {
      entry = { conversationId, refs: 0, generation: 0, folds: new Map(), ready: Promise.resolve(), dirty: false, lastEmit: 0, lastStates: '' };
      this.entries.set(conversationId, entry);
    }
    entry.refs++;
    if (entry.refs === 1) this.start(entry);
    await entry.ready;
    return this.entries.get(conversationId) === entry ? this.snapshot(conversationId) : [];
  }

  /** Drops one watch. The last one stops the tail and forgets the folds. Unwatching a conversation nobody watches is a no-op. */
  unwatch(conversationId: string): void {
    const entry = this.entries.get(conversationId);
    if (!entry) return;
    entry.refs--;
    if (entry.refs > 0) return;
    this.stop(entry);
    this.entries.delete(conversationId);
  }

  /** The conversation's agents now, the most recently active first. [] when it is not watched. */
  snapshot(conversationId: string): AgentActivity[] {
    const entry = this.entries.get(conversationId);
    if (!entry) return [];
    const now = this.now();
    return [...entry.folds.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt || (a.agentId < b.agentId ? -1 : 1))
      .slice(0, AGENT_ACTIVITY_MAX_AGENTS)
      .map((f) => agentActivityView(f, now));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.entries.values()) this.stop(entry);
    this.entries.clear();
    this.removeAllListeners();
  }

  // ---- internals ----

  private start(entry: Entry): void {
    this.follow(entry, this.o.transcriptFor(entry.conversationId));
    const tickMs = this.o.tickMs ?? AGENT_ACTIVITY_TICK_MS;
    entry.tick = setInterval(() => this.onTick(entry), tickMs);
    entry.tick.unref?.();
  }

  private stop(entry: Entry): void {
    entry.generation++;
    entry.tail?.stop();
    entry.tail = undefined;
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.tick) clearInterval(entry.tick);
    entry.timer = undefined;
    entry.tick = undefined;
    entry.buffer = undefined;
    entry.folds.clear();
  }

  /** (Re)starts following `transcriptPath` (none: nothing to follow yet). The previous transcript's agents are forgotten. */
  private follow(entry: Entry, transcriptPath: string | undefined): void {
    const gen = ++entry.generation;
    entry.tail?.stop();
    entry.tail = undefined;
    entry.folds.clear();
    entry.transcriptPath = transcriptPath;
    if (!transcriptPath) {
      entry.buffer = undefined;
      entry.ready = Promise.resolve();
      return;
    }
    // The tail starts first, recording each file's current end synchronously. The seed then reads, per file, the AGENT_SEED_BYTES
    // before that end plus whatever has been appended since. The appended part is delivered twice (once by the seed, once by the
    // tail): the fold applies a record uuid once, and the tail's records wait in `buffer` until the seed is in, so the order stays
    // the file's. The seed window is anchored at the tail's start, not at the file's end when the seed reaches it: a file that grew
    // by more than AGENT_SEED_BYTES meanwhile (one large Read result does) would otherwise leave a gap the tail alone delivers, and
    // those older records would be applied after newer ones — a finished agent read as thinking, an old call back on its monitor.
    entry.buffer = [];
    const tail = new TranscriptTail({
      transcriptPath, includeSubagents: true, lineFilter: isAgentLine, ...(this.o.pollMs !== undefined ? { pollMs: this.o.pollMs } : {}),
      onRecord: (record, file) => {
        if (entry.generation !== gen) return;
        if (entry.buffer) {
          entry.buffer.push({ record, file });
          if (entry.buffer.length > MAX_BUFFERED) entry.buffer.shift();
          return;
        }
        this.apply(entry, record, file);
      },
    });
    entry.tail = tail;
    tail.start();
    const startedAt = tail.offsets();   // synchronously after start(): nothing has been read past these yet
    entry.ready = this.seed(entry, gen, tail.sessionDir, startedAt).catch((err: unknown) => {
      console.warn('[agentActivity] seeding failed', err instanceof Error ? err.message : String(err));
    }).finally(() => {
      if (entry.generation !== gen) return;
      const buffered = entry.buffer ?? [];
      entry.buffer = undefined;
      for (const { record, file } of buffered) this.apply(entry, record, file);
      this.markDirty(entry);
    });
  }

  /**
   * Seeds from every agent transcript the tail found at its start (`startedAt`: file -> where the tail begins in it) and touched in
   * the last seedRecentMs, at most AGENT_SEED_MAX_FILES, newest first. A transcript that appears later is not seeded: the tail
   * reads such a file whole.
   */
  private async seed(entry: Entry, gen: number, sessionDir: string, startedAt: ReadonlyMap<string, number>): Promise<void> {
    const since = this.now() - (this.o.seedRecentMs ?? AGENT_SEED_RECENT_MS);
    const files: { file: string; mtimeMs: number; anchor: number }[] = [];
    for (const [file, anchor] of startedAt) {
      if (!agentOfFile(sessionDir, file)) continue;
      try {
        const st = await fsp.stat(file);
        if (st.isFile() && st.mtimeMs >= since) files.push({ file, mtimeMs: st.mtimeMs, anchor });
      } catch {
        /* gone meanwhile */
      }
      if (entry.generation !== gen) return;
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const { file, anchor } of files.slice(0, AGENT_SEED_MAX_FILES)) {
      if (entry.generation !== gen) return;
      let tail: unknown[];
      try {
        tail = await readSeedWindow(file, anchor, this.o.seedBytes ?? AGENT_SEED_BYTES);
      } catch {
        continue;
      }
      if (entry.generation !== gen) return;
      for (const record of tail) {
        if (record && typeof record === 'object' && (record as Record<string, unknown>).isSidechain === true) {
          this.apply(entry, record as Record<string, unknown>, file);
        }
      }
    }
  }

  private apply(entry: Entry, record: Record<string, unknown>, file: string): void {
    if (!entry.transcriptPath) return;
    const who = agentOfFile(entry.transcriptPath.replace(/\.jsonl$/, ''), file);
    if (!who) return;
    let fold = entry.folds.get(who.agentId);
    if (!fold) {
      fold = createAgentActivityFold(who.agentId, who.runId);
      entry.folds.set(who.agentId, fold);
      if (entry.folds.size > AGENT_ACTIVITY_MAX_AGENTS) this.evictStalest(entry, who.agentId);
    }
    if (applyAgentRecord(fold, record, { stringDiff: this.o.stringDiff ?? mainStringDiff })) this.markDirty(entry);
  }

  private evictStalest(entry: Entry, keep: string): void {
    let stalest: AgentActivityFold | undefined;
    for (const f of entry.folds.values()) {
      if (f.agentId !== keep && (!stalest || f.updatedAt < stalest.updatedAt)) stalest = f;
    }
    if (stalest) entry.folds.delete(stalest.agentId);
  }

  /** Schedules an emit: at once when the last one is older than the throttle, else when it will be. */
  private markDirty(entry: Entry): void {
    entry.dirty = true;
    if (entry.timer || entry.buffer || this.entries.get(entry.conversationId) !== entry) return;
    const throttle = this.o.throttleMs ?? AGENT_ACTIVITY_THROTTLE_MS;
    const wait = Math.max(0, entry.lastEmit + throttle - this.now());
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      this.flush(entry);
    }, wait);
    entry.timer.unref?.();
  }

  private flush(entry: Entry): void {
    if (this.disposed || !entry.dirty || this.entries.get(entry.conversationId) !== entry) return;
    entry.dirty = false;
    entry.lastEmit = this.now();
    const agents = this.snapshot(entry.conversationId);
    entry.lastStates = statesOf(agents);
    const e: MuxEvent = { type: 'session.agentActivity', conversationId: entry.conversationId, agents };
    this.emit('event', e);
  }

  private onTick(entry: Entry): void {
    if (this.disposed || this.entries.get(entry.conversationId) !== entry) return;
    const transcriptPath = this.o.transcriptFor(entry.conversationId);
    if (transcriptPath !== entry.transcriptPath) {
      // A handoff or a clear: the session writes a new transcript now, and the old one's agents are gone with its process.
      this.follow(entry, transcriptPath);
      this.markDirty(entry);
      return;
    }
    if (entry.buffer) return;
    if (statesOf(this.snapshot(entry.conversationId)) !== entry.lastStates) this.markDirty(entry);
  }
}

function statesOf(agents: readonly AgentActivity[]): string {
  return agents.map((a) => `${a.agentId}:${a.state}`).join(',');
}

/**
 * The records of `file` from `seedBytes` before `anchor` (where the tail began) to the file's end now. A first line the window
 * starts inside is dropped (it is history before the window), and so is a last line that does not parse yet (a record still being
 * written: it lies past the anchor, so the tail delivers it once complete). What was appended after the anchor is read in full, up
 * to SEED_READ_MAX; past that the window moves up to the end and gives up the order guarantee rather than the memory.
 */
async function readSeedWindow(file: string, anchor: number, seedBytes: number): Promise<unknown[]> {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const from = Math.max(0, Math.min(anchor, size) - seedBytes, size - SEED_READ_MAX);
    const at = from > 0 ? from - 1 : 0;   // one byte early: is the window's first byte the start of a line?
    const buf = Buffer.allocUnsafe(size - at);
    const { bytesRead } = await fh.read(buf, 0, buf.length, at);
    const data = buf.subarray(0, bytesRead);
    let start = 0;
    if (from > 0) {
      const nl = data[0] === NL ? 0 : data.indexOf(NL, 1);
      start = nl === -1 ? data.length : nl + 1;
    }
    const out: unknown[] = [];
    while (start < data.length) {
      let end = data.indexOf(NL, start);
      if (end === -1) end = data.length;
      let line = data.subarray(start, end);
      start = end + 1;
      if (line.length > 0 && line[line.length - 1] === CR) line = line.subarray(0, line.length - 1);
      if (line.subarray(0, BOM.length).equals(BOM)) line = line.subarray(BOM.length);
      if (line.length === 0 || !isAgentLine(line)) continue;
      try {
        out.push(JSON.parse(line.toString('utf8')));
      } catch {
        /* cut short, or not JSON */
      }
    }
    return out;
  } finally {
    await fh.close();
  }
}
