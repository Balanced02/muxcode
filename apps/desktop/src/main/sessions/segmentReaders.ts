// Segment readers (docs/ARCHITECTURE.md §5.8 "The agent seam", grok design §5): every read of a segment's transcript by SessionManager
// and TerminalManager goes through `readerFor(segment)`, so the provider that wrote a transcript is the one whose reader parses it.
// Read-only, like history.ts.
//
// Claude's reader is a thin wrapper over today's history.ts functions. Grok's (grok/history.ts) reads the session's `updates.jsonl`
// through the ACP reducer: it is ACP, not Claude JSONL (TF 10.4), and the Claude readers refuse its path besides.

import { existsSync, promises as fsp, statSync } from 'node:fs';
import path from 'node:path';
import { providerOf, type ProviderTagged } from '@shared/providers';
import type { SegmentReader } from '../agent/types';
import { codexSegmentReader } from '../codex/history';
import { copilotSegmentReader } from '../copilot/history';
import { grokSegmentReader } from '../grok/history';
import { claudeSegmentItems, findTranscript, readTailInfo, segmentItems } from './history';

/** `size:mtimeMs` of a path, '-' when it cannot be stat'ed (the history key's form, SessionManager.historyKey). */
async function statSig(p: string): Promise<string> {
  try {
    const st = await fsp.stat(p);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return '-';
  }
}

function statSigSync(p: string): string {
  try {
    const st = statSync(p);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return '-';
  }
}

/** A Claude transcript's `<sid>/subagents` dir, which its history also reads (readSubagentRecords). */
function subagentsDir(transcriptPath: string): string {
  return path.join(path.dirname(transcriptPath), path.basename(transcriptPath, '.jsonl'), 'subagents');
}

/** A Claude segment: `<profile>/projects/<slug>/<sid>.jsonl` and its `<sid>/subagents/` (TF 3.1). */
export const claudeSegmentReader: SegmentReader = {
  items: (seg, skip, o) => claudeSegmentItems(seg, skip, o),
  async tail(seg, o = {}) {
    const info = await readTailInfo(seg.transcriptPath);
    // The ai-title is the CLI's own; a custom title (the owner's /rename) is read by the import, which sets titleSource 'user' (§9.4).
    return {
      title: info.aiTitle, model: info.model, contextTokens: info.contextTokens,
      ...(o.items ? { items: segmentItems(seg, info.records, new Set()) } : {}),
    };
  },
  async statKey(seg) {
    // The transcript and its subagents dir.
    return JSON.stringify([await statSig(seg.transcriptPath), await statSig(subagentsDir(seg.transcriptPath))]);
  },
  statKeySync: (seg) => JSON.stringify([statSigSync(seg.transcriptPath), statSigSync(subagentsDir(seg.transcriptPath))]),
  async locate(seg, home) {
    // As SessionManager.locateTranscript looks (which also corrects the recorded path): where it was recorded, else by id in the profile.
    return existsSync(seg.transcriptPath) ? seg.transcriptPath : findTranscript(seg.configDir, home, seg.claudeSessionId);
  },
};

/** The reader for a segment's transcript: its provider's (`providerOf`: absent = Claude). */
export function readerFor(seg: ProviderTagged): SegmentReader {
  const provider = providerOf(seg);
  if (provider === 'grok') return grokSegmentReader;
  if (provider === 'copilot') return copilotSegmentReader;
  if (provider === 'codex') return codexSegmentReader;
  return claudeSegmentReader;
}
