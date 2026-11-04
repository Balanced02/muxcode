// A Codex segment's history. readerFor gives a Codex segment this reader. Its `updates.jsonl` is the ACP stream the driver translated
// and appended (@shared/codex/wire); Codex's own rollout is not read (TF 13.2). It goes through the ACP reducer (@shared/transcript/acp, genericAcpTool),
// so a reloaded session reads as it streamed. An optional sibling `summary.json` is read only when MuxCode wrote it.
//
// Only those two files, each a regular file, never through a symlink (lstat). `auth.json` and anything else in the Codex
// home are never opened.

import { lstatSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import type { ChatItem } from '@shared/chat';
import type { Segment } from '@shared/models';
import { genericAcpTool, itemsFromAcpLines } from '@shared/transcript/acp';
import type { SegmentReader } from '../agent/types';
import { TAIL_BYTES, finishSegmentItems } from '../sessions/history';
import { readHeadTail, readJsonlRecords } from '../sessions/jsonl';
import {
  CODEX_SUMMARY_FILE, CODEX_UPDATES_FILE, codexHomeDir, isCodexTranscriptPath, locateCodexUpdatesPath,
} from './paths';

/** summary.json is a title MuxCode wrote. A larger file is not ours and is not read. */
export const CODEX_SUMMARY_MAX_BYTES = 256 * 1024;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A Codex transcript path whose folder and file are real (no symlink in the last two steps). */
async function readableUpdates(transcriptPath: string): Promise<boolean> {
  if (!isCodexTranscriptPath(transcriptPath) || path.basename(transcriptPath) !== CODEX_UPDATES_FILE) return false;
  try {
    const [dir, file] = await Promise.all([fsp.lstat(path.dirname(transcriptPath)), fsp.lstat(transcriptPath)]);
    return dir.isDirectory() && file.isFile();
  } catch {
    return false;
  }
}

/** Every line of the session's `updates.jsonl`; [] when it is not a readable Codex transcript. */
export async function readCodexUpdates(transcriptPath: string): Promise<unknown[]> {
  if (!(await readableUpdates(transcriptPath))) return [];
  try {
    return await readJsonlRecords(transcriptPath);
  } catch {
    return [];
  }
}

async function readCodexTail(transcriptPath: string, tailBytes = TAIL_BYTES): Promise<unknown[]> {
  if (!(await readableUpdates(transcriptPath))) return [];
  try {
    return (await readHeadTail(transcriptPath, 0, tailBytes)).tail;
  } catch {
    return [];
  }
}

/** The session's `summary.json` when it is a small regular file MuxCode can parse as an object. */
export async function readCodexSummary(transcriptPath: string): Promise<Obj | undefined> {
  if (!isCodexTranscriptPath(transcriptPath)) return undefined;
  const file = path.join(path.dirname(transcriptPath), CODEX_SUMMARY_FILE);
  try {
    const [dir, st] = await Promise.all([fsp.lstat(path.dirname(transcriptPath)), fsp.lstat(file)]);
    if (!dir.isDirectory() || !st.isFile() || st.size > CODEX_SUMMARY_MAX_BYTES) return undefined;
    const v: unknown = JSON.parse(await fsp.readFile(file, 'utf8'));
    return isObj(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** A segment's items from its persisted ACP lines. */
export function codexSegmentItemsFromLines(seg: Segment, lines: readonly unknown[]): ChatItem[] {
  const items = itemsFromAcpLines(lines, {
    segmentIndex: seg.index, sessionId: seg.claudeSessionId, normaliseTool: genericAcpTool, agentName: 'Codex',
  });
  return finishSegmentItems(seg, items, items.some((i) => i.kind === 'limit'));
}

async function statSig(transcriptPath: string): Promise<string> {
  if (!isCodexTranscriptPath(transcriptPath)) return '-';
  try {
    const st = await fsp.lstat(transcriptPath);
    return st.isFile() ? `${st.size}:${st.mtimeMs}` : '-';
  } catch {
    return '-';
  }
}

function statSigSync(transcriptPath: string): string {
  if (!isCodexTranscriptPath(transcriptPath)) return '-';
  try {
    const st = lstatSync(transcriptPath);
    return st.isFile() ? `${st.size}:${st.mtimeMs}` : '-';
  } catch {
    return '-';
  }
}

/**
 * Codex's reader. `items`: every line of `updates.jsonl` through the ACP reducer; `skip` is ignored and `uuids` is [] (a Codex
 * segment is a summary or a clean start, never a fork). `tail`: summary.json's `generated_title` and, with `o.items`, the last
 * TAIL_BYTES' items. `statKey`: `updates.jsonl` only. `locate`: the recorded path, else the session's folder found by its id
 * (under `codexSessionsRoot`).
 */
export const codexSegmentReader: SegmentReader = {
  async items(seg) {
    return { items: codexSegmentItemsFromLines(seg, await readCodexUpdates(seg.transcriptPath)), uuids: [] };
  },
  async tail(seg, o = {}) {
    const [summary, lines] = await Promise.all([readCodexSummary(seg.transcriptPath), readCodexTail(seg.transcriptPath)]);
    const out: { title?: string; titleIsUser?: boolean; model?: string; contextTokens?: number; items?: ChatItem[] } = {};
    const title = typeof summary?.generated_title === 'string' ? summary.generated_title.replace(/\s+/g, ' ').trim() : '';
    if (title) {
      out.title = title;
      if (summary?.title_is_manual === true) out.titleIsUser = true;
    }
    if (o.items) out.items = codexSegmentItemsFromLines(seg, lines);
    return out;
  },
  statKey: (seg) => statSig(seg.transcriptPath),
  statKeySync: (seg) => statSigSync(seg.transcriptPath),
  async locate(seg, home, o) {
    if (await readableUpdates(seg.transcriptPath)) return seg.transcriptPath;
    if (!o?.codexSessionsRoot) return undefined;
    const found = await locateCodexUpdatesPath(o.codexSessionsRoot, codexHomeDir(seg.configDir, home), seg.claudeSessionId, seg.codexCwd);
    return found && (await readableUpdates(found)) ? found : undefined;
  },
};
