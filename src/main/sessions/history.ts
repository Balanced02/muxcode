// Conversation history from transcripts, and small pure helpers shared by SessionManager (docs/ARCHITECTURE.md §5.8, TF 3.1–3.5, 4.2).
// Read-only: transcripts are only ever read here.

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import type { ChatItem } from '@shared/chat';
import type { Account, LimitBlock, Segment, SegmentEndReason, WindowKey } from '@shared/models';
import { itemsFromRecords, recordUuid, type ToolImageSink } from '@shared/transcript/reducer';
import { classifyTranscriptRecord } from '@shared/usage/classify';
import { projectSlug, readHeadTail, readJsonlRecords } from './jsonl';
import { crossesOrgBoundary } from '@shared/accounts';

type LimitItem = Extract<ChatItem, { kind: 'limit' }>;
type SwitchItem = Extract<ChatItem, { kind: 'account_switch' }>;

/** The transcript tail read for titles, the resume model and context size (the CLI re-appends title metadata at the end, TF 3.1). */
export const TAIL_BYTES = 64 * 1024;

/** `<home>/.claude` for the default profile, else the exact config dir. */
export function profileDirFor(configDir: string | null, home: string): string {
  return configDir ?? path.join(home, '.claude');
}

/** realpath of a cwd (the CLI slugs the realpath, TF 3.2); the input when it cannot be resolved. */
export async function realCwd(cwd: string): Promise<string> {
  try {
    return await fsp.realpath(cwd);
  } catch {
    return cwd;
  }
}

/** `<profile>/projects/<slug(realCwd)>/<sid>.jsonl`: where the CLI writes a session started in that cwd (TF 3.1, 3.2). */
export function transcriptPathFor(configDir: string | null, home: string, realPath: string, sessionId: string): string {
  return path.join(profileDirFor(configDir, home), 'projects', projectSlug(realPath), `${sessionId}.jsonl`);
}

/** §0 rule 7 org-boundary rule, shared with the renderer (src/shared/accounts.ts); re-exported for existing importers. */
export { crossesOrgBoundary };

/** Segment end reason for a limit: five_hour -> limit_5h, seven_day -> limit_week, model windows -> limit_model, unknown -> limit_5h (model scope: limit_model). */
export function endReasonForBlock(block: LimitBlock): SegmentEndReason {
  if (block.kind === 'five_hour') return 'limit_5h';
  if (block.kind === 'seven_day') return 'limit_week';
  if (block.kind === 'unknown') return block.scope === 'model' ? 'limit_model' : 'limit_5h';
  return 'limit_model';
}

export function isLimitEndReason(reason: SegmentEndReason | undefined): boolean {
  return reason === 'limit_5h' || reason === 'limit_week' || reason === 'limit_model';
}

/** TF 4.2 label map: "session limit", "weekly limit", "Opus limit", …; "usage limit" when unknown. */
export function limitLabel(kind: WindowKey | 'unknown'): string {
  switch (kind) {
    case 'five_hour': return 'session limit';
    case 'seven_day': return 'weekly limit';
    case 'seven_day_opus': return 'Opus limit';
    case 'seven_day_sonnet': return 'Sonnet limit';
    case 'seven_day_overage_included': return 'Fable limit';
    case 'unknown': return 'usage limit';
    default: return kind.startsWith('model:') ? `${kind.slice('model:'.length)} limit` : 'usage limit';
  }
}

/** Limit item id: `limit:<uuid of the API error record/frame>` (the same id live and when reloaded). */
export function limitItemId(uuid: string): string {
  return `limit:${uuid}`;
}

/** Account-switch divider id: `switch:<segment id>`. */
export function switchItemId(segmentId: string): string {
  return `switch:${segmentId}`;
}

function sameLimit(a: LimitBlock, b: LimitBlock): boolean {
  return a.kind === b.kind && a.resetsAt === b.resetsAt;
}

function recordTs(record: any, fallback: number): number {
  const t = typeof record?.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
  return Number.isFinite(t) ? t : fallback;
}

/**
 * Records of a session's subagent transcripts (`<dir>/<sid>/subagents/agent-*.jsonl`, TF 3.1) with `parentToolUseId` set from the
 * `.meta.json` `toolUseId`, so the reducer nests them under their Task/Agent tool card (§3). Files without that id are skipped.
 */
export async function readSubagentRecords(transcriptPath: string): Promise<any[]> {
  const dir = path.join(path.dirname(transcriptPath), path.basename(transcriptPath, '.jsonl'), 'subagents');
  let names: string[];
  try {
    names = (await fsp.readdir(dir)).filter((n) => n.startsWith('agent-') && n.endsWith('.jsonl')).sort();
  } catch {
    return [];
  }
  const out: any[] = [];
  for (const name of names) {
    let toolUseId: unknown;
    try {
      toolUseId = JSON.parse(await fsp.readFile(path.join(dir, `${name.slice(0, -'.jsonl'.length)}.meta.json`), 'utf8'))?.toolUseId;
    } catch {
      continue;
    }
    if (typeof toolUseId !== 'string' || !toolUseId) continue;
    try {
      for (const r of await readJsonlRecords(path.join(dir, name))) out.push({ ...r, parentToolUseId: toolUseId });
    } catch {
      /* unreadable: skipped */
    }
  }
  return out;
}

/** Main records in file order with subagent records merged in by timestamp (a subagent record goes before the first later main record). */
export function mergeByTimestamp(main: any[], side: any[]): any[] {
  if (side.length === 0) return main;
  const ts = (r: any) => (typeof r?.timestamp === 'string' ? Date.parse(r.timestamp) : NaN);
  const pending = side.map((r, i) => ({ r, t: ts(r), i })).sort((a, b) => (Number.isFinite(a.t) && Number.isFinite(b.t) ? a.t - b.t : 0) || a.i - b.i);
  const out: any[] = [];
  let k = 0;
  for (const r of main) {
    const t = ts(r);
    if (Number.isFinite(t)) while (k < pending.length && Number.isFinite(pending[k]!.t) && pending[k]!.t < t) out.push(pending[k++]!.r);
    out.push(r);
  }
  while (k < pending.length) out.push(pending[k++]!.r);
  return out;
}

/** Every record of a transcript; [] when the file is missing or unreadable. */
export async function readSegmentRecords(transcriptPath: string): Promise<any[]> {
  if (!transcriptPath || !existsSync(transcriptPath)) return [];
  try {
    return await readJsonlRecords(transcriptPath);
  } catch {
    return [];
  }
}

/**
 * Items of one segment from its own transcript records. Records whose uuid is in `skipUuids` (the previous segment's records:
 * a `--fork-session` copies the chain with uuids kept, TF 3.4) are dropped. Limit items are added after each API error record that
 * classifies as a limit (deduped by kind + resetsAt), and a segment that ended on a limit without such a record gets one at its end.
 * The first user item of a `summary` segment is flagged `handoffSummary`. `subagentRecords` (readSubagentRecords) are merged in by time
 * and nested under their tool card; they never produce limit items (a subagent's API error surfaces in its Task result, §3).
 */
export function segmentItems(segment: Segment, records: any[], skipUuids: ReadonlySet<string>, subagentRecords: any[] = [],
  o: { images?: ToolImageSink } = {}): ChatItem[] {
  const own = skipUuids.size ? records.filter((r) => {
    const id = recordUuid(r);
    return !id || !skipUuids.has(id);
  }) : records;
  const items = itemsFromRecords(subagentRecords.length ? mergeByTimestamp(own, subagentRecords) : own, { segmentIndex: segment.index }, o);
  const limits: LimitItem[] = [];
  for (const r of own) {
    if (r?.type !== 'assistant' || (r.isApiErrorMessage !== true && typeof r.error !== 'string')) continue;
    const ts = recordTs(r, segment.startedAt);
    const block = classifyTranscriptRecord(segment.accountId, r, ts).block;
    const uuid = recordUuid(r);
    if (!block || !uuid || limits.some((l) => sameLimit(l.block, block))) continue;
    const item: LimitItem = { kind: 'limit', id: limitItemId(uuid), block, ts, segmentIndex: segment.index };
    limits.push(item);
    const at = items.findIndex((i) => i.id === uuid);
    if (at >= 0) items.splice(at + 1, 0, item);
    else items.push(item);
  }
  if (limits.length === 0 && isLimitEndReason(segment.endReason)) {
    const kind: WindowKey | 'unknown' = segment.endReason === 'limit_5h' ? 'five_hour' : segment.endReason === 'limit_week' ? 'seven_day' : 'unknown';
    const ts = segment.endedAt ?? items[items.length - 1]?.ts ?? segment.startedAt;
    items.push({
      kind: 'limit', id: limitItemId(segment.id), ts, segmentIndex: segment.index,
      block: { accountId: segment.accountId, kind, scope: segment.endReason === 'limit_model' ? 'model' : 'account', resetsAt: null, observedAt: ts },
    });
  }
  if (segment.handoffMode === 'summary') {
    const at = items.findIndex((i) => i.kind === 'user' && !i.synthetic);
    if (at >= 0) items[at] = { ...(items[at] as Extract<ChatItem, { kind: 'user' }>), handoffSummary: true };
  }
  return items;
}

/** The divider in front of segment k>0 (with the segment's handoff mode and first-turn cache cost). */
export function switchItem(prev: Segment, segment: Segment): SwitchItem {
  const item: SwitchItem = {
    kind: 'account_switch', id: switchItemId(segment.id), fromAccountId: prev.accountId, toAccountId: segment.accountId,
    ts: segment.startedAt, segmentIndex: segment.index,
  };
  if (segment.firstTurnCacheCreationTokens !== undefined) item.cacheCreationTokens = segment.firstTurnCacheCreationTokens;
  item.handoffMode = segment.handoffMode ?? 'full_history';
  return item;
}

/**
 * Whole-conversation history (§5.8 "Loading history"): per segment, items from that segment's own transcript without the previous
 * segment's records (fork segments only: `full_history`, or no handoffMode in v1 data), an `account_switch` divider at every
 * boundary. Ids stay unique (a repeated id keeps its first item).
 */
export async function loadConversationItems(segments: Segment[], read: (p: string) => Promise<any[]> = readSegmentRecords,
  readSubagents: (p: string) => Promise<any[]> = readSubagentRecords, o: { images?: ToolImageSink } = {}): Promise<ChatItem[]> {
  const ordered = [...segments].sort((a, b) => a.index - b.index);
  const out: ChatItem[] = [];
  const ids = new Set<string>();
  let prev: Segment | undefined;
  let prevUuids = new Set<string>();
  for (const seg of ordered) {
    const records = await read(seg.transcriptPath);
    const subagents = await readSubagents(seg.transcriptPath);
    if (prev && (prev.accountId !== seg.accountId || seg.handoffMode !== undefined)) {
      const divider = switchItem(prev, seg);
      if (!ids.has(divider.id)) {
        ids.add(divider.id);
        out.push(divider);
      }
    }
    // Only a fork copies the previous chain (TF 3.4): summary and clean segments are new sessions and keep every record.
    const skip = seg.handoffMode === 'summary' || seg.handoffMode === 'clean' ? new Set<string>() : prevUuids;
    for (const item of segmentItems(seg, records, skip, subagents, o)) {
      if (ids.has(item.id)) continue;
      ids.add(item.id);
      out.push(item);
    }
    prevUuids = new Set(records.map(recordUuid).filter((u): u is string => !!u));
    prev = seg;
  }
  return out;
}

/**
 * Context size of ONE API request: input + cache creation + cache read + output tokens of an assistant message's `usage`; undefined when
 * that is not positive. Never a `result` frame's usage: it adds up every request of the turn (a tool loop counts the context once per call).
 */
export function contextTokensFromUsage(usage: unknown): number | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as Record<string, unknown>;
  const total = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens']
    .reduce((n, k) => n + (typeof u[k] === 'number' && Number.isFinite(u[k]) ? (u[k] as number) : 0), 0);
  return total > 0 ? total : undefined;
}

export interface TailInfo {
  aiTitle?: string;
  customTitle?: string;
  /** Model of the newest real assistant record (not `<synthetic>`). */
  model?: string;
  /** input + cache creation + cache read + output tokens of the newest assistant record with usage. */
  contextTokens?: number;
  records: any[];
}

/** Titles, model and context size from the last TAIL_BYTES of a transcript. Missing file: `{ records: [] }`. */
export async function readTailInfo(transcriptPath: string, tailBytes: number = TAIL_BYTES): Promise<TailInfo> {
  let records: any[] = [];
  try {
    records = (await readHeadTail(transcriptPath, 0, tailBytes)).tail;
  } catch {
    return { records: [] };
  }
  const info: TailInfo = { records };
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (!r || typeof r !== 'object') continue;
    if (info.aiTitle === undefined && r.type === 'ai-title' && typeof r.aiTitle === 'string' && r.aiTitle.trim()) info.aiTitle = r.aiTitle.trim();
    if (info.customTitle === undefined && r.type === 'custom-title' && typeof r.customTitle === 'string' && r.customTitle.trim()) {
      info.customTitle = r.customTitle.trim();
    }
    if (r.type === 'assistant' && !r.isSidechain && r.message && typeof r.message === 'object') {
      const m = r.message;
      if (info.model === undefined && typeof m.model === 'string' && m.model && m.model !== '<synthetic>') info.model = m.model;
      if (info.contextTokens === undefined && m.model !== '<synthetic>') info.contextTokens = contextTokensFromUsage(m.usage);
    }
  }
  return info;
}

/** `<profile>/projects/*\/<sid>.jsonl` (first match), for a transcript that is not where it was expected. */
export async function findTranscript(configDir: string | null, home: string, sessionId: string): Promise<string | undefined> {
  const root = path.join(profileDirFor(configDir, home), 'projects');
  let dirs: string[] = [];
  try {
    dirs = (await fsp.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return undefined;
  }
  for (const d of dirs) {
    const p = path.join(root, d, `${sessionId}.jsonl`);
    if (existsSync(p)) return p;
  }
  return undefined;
}

/** One-line prompt title (§9.4 (b)): the first line, whitespace collapsed, at most 80 code points. '' when blank. */
export function promptTitle(text: string): string {
  const line = text.trim().split('\n', 1)[0] ?? '';
  return Array.from(line.replace(/\s+/g, ' ').trim()).slice(0, 80).join('').trim();
}

/** POSIX single-quoting for a copyable shell command. */
export function shellQuote(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
