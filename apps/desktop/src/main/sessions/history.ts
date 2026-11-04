// Conversation history from transcripts, and small pure helpers shared by SessionManager (docs/ARCHITECTURE.md §5.8, TF 3.1–3.5, 4.2).
// Read-only: transcripts are only ever read here.

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import type { ChatItem } from '@shared/chat';
import type { Account, LimitBlock, RemovalObstacle, Segment, SegmentEndReason, WindowKey } from '@shared/models';
import { itemsFromRecords, recordUuid, type ToolImageSink } from '@shared/transcript/reducer';
import { classifyTranscriptRecord } from '@shared/usage/classify';
import { projectSlug, readHeadTail, readJsonlRecords } from './jsonl';
import { crossesOrgBoundary } from '@shared/accounts';
import { isCodexTranscriptPath } from '@shared/codex/paths';
import { isCopilotTranscriptPath } from '@shared/copilot/paths';
import { isGrokTranscriptPath } from '@shared/grok/paths';
import type { SegmentReader } from '../agent/types';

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

/**
 * The sidecar directory of a transcript: `<dirname>/<sid>/`, which holds `subagents/agent-*.jsonl` and their `.meta.json` (TF 3.1).
 * undefined when the path has no usable `<sid>` basename, so a caller that deletes never builds a path from an empty or relative name.
 */
export function sidecarDirFor(transcriptPath: string): string | undefined {
  if (!transcriptPath) return undefined;
  const sid = path.basename(transcriptPath, '.jsonl');
  if (!sid || sid === '.' || sid === '..' || sid.includes(path.sep) || sid === path.basename(transcriptPath)) return undefined;
  return path.join(path.dirname(transcriptPath), sid);
}

// ---- the per-session footprint a removal deletes (TF 3.1 storage inventory, TF 3.7 the CLI's own retention sweep) ----

/** One path of a session's footprint. `kind` is what the confirmation and the notice weigh it by (RemovalObstacle.kind). */
export interface FootprintEntry {
  path: string;
  kind: 'transcript' | 'file-history' | 'other';
  dir: boolean;
  sizeBytes: number;               // 0 for a directory
  fileCount?: number;              // entries directly inside, for `file-history/<sid>/`
}

/** What `sessionFootprint` found, and what it refuses to touch with the reason why. */
export interface Footprint {
  entries: FootprintEntry[];
  /** `RemovalObstacle` rather than a structural twin of it: the two are identical today and free to drift apart tomorrow. */
  blocked: RemovalObstacle[];
}

/** True when `p` resolves strictly inside `base`. Compares the paths as given, so a profile whose `projects/` is a symlink (TF 3.7 option A) still contains its own transcripts. */
const insideDir = (base: string, p: string): boolean => {
  const rel = path.relative(base, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** lstat that never throws, and never follows the link: a symlink is reported as a symlink. */
async function peek(p: string): Promise<{ dir: boolean; link: boolean; sizeBytes: number } | undefined> {
  try {
    const st = await fsp.lstat(p);
    return { dir: st.isDirectory(), link: st.isSymbolicLink(), sizeBytes: st.size };
  } catch {
    return undefined;
  }
}

/** The tmp mirror's root, `<tmpdir>/claude-<uid>` (TF 3.7); undefined where the platform has no uid to key it by. */
export function tmpMirrorRoot(tmpdir: string, uid: number | undefined): string | undefined {
  return typeof uid === 'number' && Number.isInteger(uid) && uid >= 0 ? path.join(tmpdir, `claude-${uid}`) : undefined;
}

/** `todos/<sid>.json` and `todos/<sid>-agent-<id>.json` in one profile, found by listing `todos/` rather than by guessing agent ids. */
async function todoFiles(profileRoot: string, sid: string): Promise<string[]> {
  const dir = path.join(profileRoot, 'todos');
  const names = await fsp.readdir(dir).catch(() => [] as string[]);
  return names
    .filter((n) => n === `${sid}.json` || (n.startsWith(`${sid}-agent-`) && n.endsWith('.json')))
    .sort()
    .map((n) => path.join(dir, n));
}

/**
 * Everything one Claude session keys to its own id inside one config dir, so retiring a session really retires it. The list is TF 3.1's
 * storage inventory read together with TF 3.7's description of the CLI's own retention sweep, which is the reference for what belongs to
 * a session: beside `<sid>.jsonl` the sweep also drops `<sid>/`, the sidecars, `.cast`, `.dir-sync.json`, `.jsonl.superseded-*` and the
 * tmp mirror. So:
 *
 *   projects/<slug>/<sid>.jsonl                                  the transcript
 *   projects/<slug>/<sid>.jsonl.superseded-*                     a VERBATIM COPY of the same transcript — leaving it behind leaves the conversation on disk
 *   projects/<slug>/<sid>/                                       subagent transcripts, tool-results, workflow snapshots, custom-title
 *   projects/<slug>/<sid>.{desktop-released,ccr-tip,precompact,dir-sync}.json, <sid>.cast, <sid>.jsonl.compact.tmp.*
 *   file-history/<sid>/                                          pre-edit copies of the OWNER'S OWN source files (named apart: not conversation)
 *   tasks/<sid>/ , session-env/<sid>/ , debug/<sid>.txt
 *   todos/<sid>.json , todos/<sid>-agent-*.json                  the legacy TodoWrite store (TF 3.1), still read by older profiles
 *   <tmpdir>/claude-<uid>/<slug>/<sid>                           the tmp mirror
 *
 * Deliberately NOT here, because they are not the session's alone: `projects/<slug>/memory/` (the project's auto memory), `history.jsonl`
 * (global prompt history), `.claude.json`, `sessions/<pid>.json` (a live-process registry the CLI prunes itself), and `shell-snapshots/`
 * (`snapshot-<shell>-<ts>-<rand>.sh`: the owner's shell functions and aliases, named by no session id, so no file of it is one session's).
 *
 * Safety, applied to every path: it must sit inside `profileRoot` (or the tmp mirror root), the session id must be a usable single path
 * segment, and a symlinked entry is never followed or deleted — it is reported in `blocked`, which is also what the CLI's sweep does with
 * symlinks under `projects/`. Read-only: this function only stats and lists.
 */
export async function sessionFootprint(
  transcriptPath: string,
  profileRoot: string,
  tmpRoot?: string,
): Promise<Footprint> {
  const out: Footprint = { entries: [], blocked: [] };
  const sidecar = sidecarDirFor(transcriptPath);
  const projectsRoot = path.join(profileRoot, 'projects');
  if (!sidecar || !insideDir(projectsRoot, transcriptPath)) return out;   // the caller has already said why in `blocked`
  const sid = path.basename(sidecar);
  const slugDir = path.dirname(transcriptPath);
  const slug = path.basename(slugDir);

  const add = async (p: string, kind: FootprintEntry['kind'], root: string, opts?: { count?: boolean }): Promise<void> => {
    if (!insideDir(root, p)) return;
    const st = await peek(p);
    if (!st) return;                                                      // not on disk: nothing to delete and nothing to report
    if (st.link) {
      out.blocked.push({ what: p, kind, reason: 'It is a symbolic link, and MuxCode never follows one out of the profile to delete what it points at.' });
      return;
    }
    const entry: FootprintEntry = { path: p, kind, dir: st.dir, sizeBytes: st.dir ? 0 : st.sizeBytes };
    if (opts?.count && st.dir) entry.fileCount = await fsp.readdir(p).then((n) => n.length, () => 0);
    out.entries.push(entry);
  };

  // `projects/<slug>/`: the transcript, its verbatim copies and its sidecars, found by reading the directory rather than by guessing
  // suffixes, so `.jsonl.compact.tmp.<n>` and `.jsonl.superseded-<ts>` are covered whatever the CLI appends to them.
  let names: string[] = [];
  try {
    names = await fsp.readdir(slugDir);
  } catch {
    names = [];
  }
  const transcripts: string[] = [];
  const others: string[] = [];
  for (const name of names.sort()) {
    if (name === `${sid}.jsonl` || name.startsWith(`${sid}.jsonl.superseded-`)) transcripts.push(name);
    else if (name === sid || name.startsWith(`${sid}.`)) others.push(name);
  }
  for (const name of transcripts) await add(path.join(slugDir, name), 'transcript', projectsRoot);
  for (const name of others) await add(path.join(slugDir, name), 'other', projectsRoot);

  await add(path.join(profileRoot, 'file-history', sid), 'file-history', profileRoot, { count: true });
  await add(path.join(profileRoot, 'tasks', sid), 'other', profileRoot);
  await add(path.join(profileRoot, 'session-env', sid), 'other', profileRoot);
  await add(path.join(profileRoot, 'debug', `${sid}.txt`), 'other', profileRoot);
  for (const p of await todoFiles(profileRoot, sid)) await add(p, 'other', profileRoot);
  if (tmpRoot && slug && slug !== '.' && slug !== '..') await add(path.join(tmpRoot, slug, sid), 'other', tmpRoot);
  return out;
}

/**
 * The footprint keyed by SESSION ID instead of by a transcript path: what the CLI's own uneven sweep leaves behind when the `.jsonl` is
 * already gone (TF 3.7) — `file-history/<sid>/`, `tasks/<sid>/`, `session-env/<sid>/`, `debug/<sid>.txt`, `todos/<sid>*.json` and the tmp
 * mirror's `<slug>/<sid>`.
 *
 * Nothing under `projects/` is listed: a session that still has a transcript belongs to `sessionFootprint`, which finds its sidecars by
 * reading the slug directory. The same safety applies — every path must sit inside its root, a symlink is reported and never followed, and
 * an unusable id gives nothing. Read-only.
 */
export async function orphanFootprint(sessionId: string, profileRoot: string, tmpRoot?: string): Promise<Footprint> {
  const out: Footprint = { entries: [], blocked: [] };
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!sid || sid === '.' || sid === '..' || sid.includes(path.sep)) return out;

  const add = async (p: string, kind: FootprintEntry['kind'], root: string, opts?: { count?: boolean }): Promise<void> => {
    if (!insideDir(root, p)) return;
    const st = await peek(p);
    if (!st) return;
    if (st.link) {
      out.blocked.push({ what: p, kind, reason: 'It is a symbolic link, and MuxCode never follows one out of the profile to delete what it points at.' });
      return;
    }
    const entry: FootprintEntry = { path: p, kind, dir: st.dir, sizeBytes: st.dir ? 0 : st.sizeBytes };
    if (opts?.count && st.dir) entry.fileCount = await fsp.readdir(p).then((n) => n.length, () => 0);
    out.entries.push(entry);
  };

  await add(path.join(profileRoot, 'file-history', sid), 'file-history', profileRoot, { count: true });
  await add(path.join(profileRoot, 'tasks', sid), 'other', profileRoot);
  await add(path.join(profileRoot, 'session-env', sid), 'other', profileRoot);
  await add(path.join(profileRoot, 'debug', `${sid}.txt`), 'other', profileRoot);
  for (const p of await todoFiles(profileRoot, sid)) await add(p, 'other', profileRoot);
  // The tmp mirror is keyed by slug as well as id, and with the transcript gone the slug is unknown: every slug dir is checked for it.
  if (tmpRoot) {
    for (const slug of await fsp.readdir(tmpRoot).catch(() => [] as string[])) {
      if (slug === '.' || slug === '..') continue;
      await add(path.join(tmpRoot, slug, sid), 'other', tmpRoot);
    }
  }
  return out;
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
  if (isGrokTranscriptPath(transcriptPath) || isCopilotTranscriptPath(transcriptPath) || isCodexTranscriptPath(transcriptPath)) return [];   // neither ACP stream has a Claude sidecar
  const sidecar = sidecarDirFor(transcriptPath);
  if (!sidecar) return [];
  const dir = path.join(sidecar, 'subagents');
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

/**
 * Every record of a transcript; [] when the file is missing or unreadable, and for a Grok session's `updates.jsonl` (ACP, not Claude
 * JSONL: only the Grok reader parses it, grok design §5).
 */
export async function readSegmentRecords(transcriptPath: string): Promise<any[]> {
  if (!transcriptPath || isGrokTranscriptPath(transcriptPath) || isCopilotTranscriptPath(transcriptPath) || isCodexTranscriptPath(transcriptPath) || !existsSync(transcriptPath)) return [];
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
  return finishSegmentItems(segment, items, limits.length > 0);
}

/**
 * What every segment's items get at the end, whichever provider wrote them (segmentItems; the Grok reader): a segment that ended on a
 * limit without a limit item of its own (`hasLimit`) gets one at its end, and the first user item of a `summary` segment is flagged
 * `handoffSummary`. Changes `items` in place and returns it.
 */
export function finishSegmentItems(segment: Segment, items: ChatItem[], hasLimit: boolean): ChatItem[] {
  if (!hasLimit && isLimitEndReason(segment.endReason)) {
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
  // The seam of a context clear (§5.8d), kept in step with the live builder in SessionManager.clearContext. Without it a reload turns
  // "Context cleared" into "Continued with <the alias it was already on>" — the same seam, worded as a switch that never happened.
  if (segment.cleared) item.cleared = true;
  return item;
}

/**
 * One Claude segment's history: its transcript's records and its subagents' (readSubagentRecords) through segmentItems, less the records
 * in `skip`, and the uuids of its records (the next fork segment's `skip`). The Claude SegmentReader's `items` (segmentReaders.ts).
 */
export async function claudeSegmentItems(seg: Segment, skip: ReadonlySet<string>, o: { images?: ToolImageSink } = {},
  read: (p: string) => Promise<any[]> = readSegmentRecords, readSubagents: (p: string) => Promise<any[]> = readSubagentRecords,
): Promise<{ items: ChatItem[]; uuids: string[] }> {
  const records = await read(seg.transcriptPath);
  const subagents = await readSubagents(seg.transcriptPath);
  return { items: segmentItems(seg, records, skip, subagents, o), uuids: records.map(recordUuid).filter((u): u is string => !!u) };
}

/**
 * Whole-conversation history (§5.8 "Loading history"): per segment, items from that segment's own transcript without the previous
 * segment's records (fork segments only: `full_history`, or no handoffMode in v1 data), an `account_switch` divider at every
 * boundary. Ids stay unique (a repeated id keeps its first item).
 *
 * `o.readerFor` (SessionManager passes segmentReaders' readerFor) reads each segment with its provider's reader, so a Grok segment never
 * reaches the Claude reader (grok design §5). Without it every segment is read as Claude's, with `read` and `readSubagents` (tests).
 */
export async function loadConversationItems(segments: Segment[], read: (p: string) => Promise<any[]> = readSegmentRecords,
  readSubagents: (p: string) => Promise<any[]> = readSubagentRecords,
  o: { images?: ToolImageSink; readerFor?: (seg: Segment) => SegmentReader } = {}): Promise<ChatItem[]> {
  const ordered = [...segments].sort((a, b) => a.index - b.index);
  const out: ChatItem[] = [];
  const ids = new Set<string>();
  let prev: Segment | undefined;
  let prevUuids = new Set<string>();
  for (const seg of ordered) {
    // Only a fork copies the previous chain (TF 3.4): summary and clean segments are new sessions and keep every record.
    const skip = seg.handoffMode === 'summary' || seg.handoffMode === 'clean' ? new Set<string>() : prevUuids;
    const own = o.readerFor
      ? await o.readerFor(seg).items(seg, skip, { images: o.images })
      : await claudeSegmentItems(seg, skip, { images: o.images }, read, readSubagents);
    if (prev && (prev.accountId !== seg.accountId || seg.handoffMode !== undefined)) {
      const divider = switchItem(prev, seg);
      if (!ids.has(divider.id)) {
        ids.add(divider.id);
        out.push(divider);
      }
    }
    for (const item of own.items) {
      if (ids.has(item.id)) continue;
      ids.add(item.id);
      out.push(item);
    }
    prevUuids = new Set(own.uuids);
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

/**
 * Titles, model and context size from the last TAIL_BYTES of a transcript. Missing file, and a Grok session's `updates.jsonl` (its tail is
 * the Grok reader's, grok design §5): `{ records: [] }`.
 */
export async function readTailInfo(transcriptPath: string, tailBytes: number = TAIL_BYTES): Promise<TailInfo> {
  if (isGrokTranscriptPath(transcriptPath) || isCopilotTranscriptPath(transcriptPath) || isCodexTranscriptPath(transcriptPath)) return { records: [] };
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
