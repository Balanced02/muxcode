// A Grok segment's history (docs/ARCHITECTURE.md §5.8 "Loading history"; grok design §5, D5): the SegmentReader readerFor gives a Grok
// segment. Its `updates.jsonl`, the persisted ACP stream (TF 10.4, 10.12), goes through the ACP reducer the live driver runs
// (@shared/transcript/acp with @shared/grok/tools), so a reloaded session reads as it streamed; `summary.json` beside it gives the title.
// Read-only.
//
// Only the segment's own session folder is read, and only two files in it: the `updates.jsonl` the segment records (it must be a Grok
// transcript path, isGrokTranscriptPath) and its sibling `summary.json`, each a regular file, never through a symlink (lstat). Nothing else
// in a Grok home is opened: not `auth.json` (the credential, §0 rule 1, TF 10.3), not `chat_history.jsonl` (an injected <user_info> block
// and encrypted reasoning, TF 10.4), not `subagents/`, `prompt_history.jsonl` or `events.jsonl`. A partial last line (grok still writing)
// and a missing file read as what is there.

import { lstatSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import type { ChatItem } from '@shared/chat';
import type { Segment } from '@shared/models';
import { grokToolView } from '@shared/grok/tools';
import { itemsFromAcpLines } from '@shared/transcript/acp';
import type { SegmentReader } from '../agent/types';
import { TAIL_BYTES, finishSegmentItems } from '../sessions/history';
import { readHeadTail, readJsonlRecords } from '../sessions/jsonl';
import { GROK_SUMMARY_FILE, GROK_UPDATES_FILE, grokHomeDir, isGrokTranscriptPath, locateGrokUpdatesPath } from './paths';

/** summary.json is a few hundred bytes (TF 10.12 keys); a larger one is not Grok's and is not read. */
export const GROK_SUMMARY_MAX_BYTES = 256 * 1024;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A Grok transcript path whose folder and file are real (no symlink in the last two steps): the only kind this module opens. */
async function readableUpdates(transcriptPath: string): Promise<boolean> {
  if (!isGrokTranscriptPath(transcriptPath) || path.basename(transcriptPath) !== GROK_UPDATES_FILE) return false;
  try {
    const [dir, file] = await Promise.all([fsp.lstat(path.dirname(transcriptPath)), fsp.lstat(transcriptPath)]);
    return dir.isDirectory() && file.isFile();
  } catch {
    return false;
  }
}

/** Every line of the session's `updates.jsonl`, parsed (blank, invalid and partial lines skipped); [] when it is not there. */
export async function readGrokUpdates(transcriptPath: string): Promise<unknown[]> {
  if (!(await readableUpdates(transcriptPath))) return [];
  try {
    return await readJsonlRecords(transcriptPath);
  } catch {
    return [];
  }
}

/** The lines inside the last `tailBytes` of `updates.jsonl` (complete lines only). */
async function readGrokTail(transcriptPath: string, tailBytes = TAIL_BYTES): Promise<unknown[]> {
  if (!(await readableUpdates(transcriptPath))) return [];
  try {
    return (await readHeadTail(transcriptPath, 0, tailBytes)).tail;
  } catch {
    return [];
  }
}

/**
 * The session's `summary.json` (beside `updates.jsonl`), parsed; undefined when missing, a symlink or in a symlinked folder, too large or
 * not an object.
 */
export async function readGrokSummary(transcriptPath: string): Promise<Obj | undefined> {
  if (!isGrokTranscriptPath(transcriptPath)) return undefined;
  const file = path.join(path.dirname(transcriptPath), GROK_SUMMARY_FILE);
  try {
    const [dir, st] = await Promise.all([fsp.lstat(path.dirname(transcriptPath)), fsp.lstat(file)]);
    if (!dir.isDirectory() || !st.isFile() || st.size > GROK_SUMMARY_MAX_BYTES) return undefined;
    const v: unknown = JSON.parse(await fsp.readFile(file, 'utf8'));
    return isObj(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** A segment's items from its persisted ACP lines: the reducer, then the end-of-segment limit item and the handoff summary flag (§5.8). */
export function grokSegmentItemsFromLines(seg: Segment, lines: readonly unknown[]): ChatItem[] {
  const items = itemsFromAcpLines(lines, { segmentIndex: seg.index, sessionId: seg.claudeSessionId, normaliseTool: grokToolView, agentName: 'Grok' });
  return finishSegmentItems(seg, items, items.some((i) => i.kind === 'limit'));
}

/**
 * The context size of the newest request the lines show: the largest envelope `_meta.totalTokens` among the newest prompt's agent frames
 * (Grok stamps every streamed frame with the conversation's size so far, TF 10.5, 10.12; `response_completed`, which has the exact one,
 * is not persisted). undefined when no frame has one.
 */
export function grokContextTokens(lines: readonly unknown[]): number | undefined {
  let best: number | undefined;
  let prompt: string | undefined;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const meta = isObj(line) && isObj(line.params) && isObj(line.params._meta) ? line.params._meta : undefined;
    const tokens = meta?.totalTokens;
    if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) continue;
    const id = typeof meta!.promptId === 'string' ? meta!.promptId : '';
    if (best === undefined) {
      best = tokens;
      prompt = id;
    } else if (id === prompt) best = Math.max(best, tokens);
    else break;
  }
  return best;
}

/** `size:mtimeMs` of the session's `updates.jsonl`, '-' when it is not a readable one (the history key's form, SessionManager.historyKey). */
async function statSig(transcriptPath: string): Promise<string> {
  if (!isGrokTranscriptPath(transcriptPath)) return '-';
  try {
    const st = await fsp.lstat(transcriptPath);
    return st.isFile() ? `${st.size}:${st.mtimeMs}` : '-';
  } catch {
    return '-';
  }
}

/** statSig, synchronously (SessionManager.historyKeySync, taken as a process exits). */
function statSigSync(transcriptPath: string): string {
  if (!isGrokTranscriptPath(transcriptPath)) return '-';
  try {
    const st = lstatSync(transcriptPath);
    return st.isFile() ? `${st.size}:${st.mtimeMs}` : '-';
  } catch {
    return '-';
  }
}

/**
 * Grok's reader. `items`: every line of `updates.jsonl` through the ACP reducer; `skip` is ignored and `uuids` is [] (a Grok segment is a
 * summary or a clean start, never a fork of the segment before it, grok design D17). `tail`: summary.json's `generated_title`
 * (`title_is_manual` → `titleIsUser`) and `current_model_id` (for display: never sent to grok), the context size of the newest request,
 * and with `o.items` the last TAIL_BYTES' items. `statKey`: `updates.jsonl` only (the title is not an item). `locate`: the recorded path,
 * else the session's folder found by its id in the account's home (`grokCwd`'s folder first).
 */
export const grokSegmentReader: SegmentReader = {
  async items(seg) {
    return { items: grokSegmentItemsFromLines(seg, await readGrokUpdates(seg.transcriptPath)), uuids: [] };
  },
  async tail(seg, o = {}) {
    const [summary, lines] = await Promise.all([readGrokSummary(seg.transcriptPath), readGrokTail(seg.transcriptPath)]);
    const out: { title?: string; titleIsUser?: boolean; model?: string; contextTokens?: number; items?: ChatItem[] } = {};
    const title = typeof summary?.generated_title === 'string' ? summary.generated_title.replace(/\s+/g, ' ').trim() : '';
    if (title) {
      out.title = title;
      if (summary?.title_is_manual === true) out.titleIsUser = true;
    }
    if (typeof summary?.current_model_id === 'string' && summary.current_model_id) out.model = summary.current_model_id;
    const context = grokContextTokens(lines);
    if (context !== undefined) out.contextTokens = context;
    if (o.items) out.items = grokSegmentItemsFromLines(seg, lines);
    return out;
  },
  statKey: (seg) => statSig(seg.transcriptPath),
  statKeySync: (seg) => statSigSync(seg.transcriptPath),
  async locate(seg, home) {
    if (await readableUpdates(seg.transcriptPath)) return seg.transcriptPath;
    const found = await locateGrokUpdatesPath(grokHomeDir(seg.configDir, home), seg.claudeSessionId, seg.grokCwd);
    return found && (await readableUpdates(found)) ? found : undefined;
  },
};
