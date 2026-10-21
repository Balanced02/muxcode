// Segment readers (docs/ARCHITECTURE.md §5.8 "The agent seam", grok design §5): every read of a segment's transcript by SessionManager
// and TerminalManager goes through `readerFor(segment)`, so the provider that wrote a transcript is the one whose reader parses it.
// Read-only, like history.ts.
//
// Claude's reader is a thin wrapper over today's history.ts functions. Grok's comes with Grok history; until then a Grok segment gets a
// reader that returns nothing and never touches its path: a Grok `updates.jsonl` is ACP, not Claude JSONL (TF 10.4), and the Claude
// readers would parse it as if it were.

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { providerOf, type ProviderTagged } from '@shared/providers';
import type { SegmentReader } from '../agent/types';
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
    // The transcript and its subagents dir, as SessionManager's history key stats them.
    const subagents = path.join(path.dirname(seg.transcriptPath), path.basename(seg.transcriptPath, '.jsonl'), 'subagents');
    return JSON.stringify([await statSig(seg.transcriptPath), await statSig(subagents)]);
  },
  async locate(seg, home) {
    // As SessionManager.locateTranscript looks (which also corrects the recorded path): where it was recorded, else by id in the profile.
    return existsSync(seg.transcriptPath) ? seg.transcriptPath : findTranscript(seg.configDir, home, seg.claudeSessionId);
  },
};

/**
 * A Grok segment, until Grok history lands (grok design P6): nothing, read from nowhere. Its `updates.jsonl` is never opened or
 * stat'ed here, so no Claude reader parses an ACP stream and nothing in a Grok home is touched through this path.
 */
export const grokPendingSegmentReader: SegmentReader = {
  items: async () => ({ items: [], uuids: [] }),
  tail: async () => ({}),
  statKey: async () => '-',
  locate: async () => undefined,
};

/** The reader for a segment's transcript: its provider's (`providerOf`: absent = Claude). */
export function readerFor(seg: ProviderTagged): SegmentReader {
  return providerOf(seg) === 'grok' ? grokPendingSegmentReader : claudeSegmentReader;
}
