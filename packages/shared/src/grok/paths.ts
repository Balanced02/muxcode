// Grok session paths every side can test without node imports (docs/ARCHITECTURE.md §2e). Pure TS.
//
// A Grok session's persisted ACP stream is `<GROK_HOME|~/.grok>/sessions/<encodeURIComponent(cwd)>/<sessionId>/updates.jsonl`, where a
// cwd whose encoded name is over 255 bytes becomes "a slug plus a hash" (TF 10.4). A Claude transcript is `<profile>/projects/<slug>/
// <sid>.jsonl` and never ends in `updates.jsonl`, so the two can't be confused. ConversationStore ties `Segment.provider` to this test
// (`(seg.provider === 'grok') === isGrokTranscriptPath(seg.transcriptPath)`), and the Claude history readers (readTailInfo,
// readSegmentRecords, readSubagentRecords) return nothing for such a path: only the Grok reader parses it (grok design §5).

/** `/sessions/<one dir>/<uuid>/updates.jsonl` at the end of a path (ids are UUIDv7 or a client-chosen UUID, TF 10.4, TF 10.12). */
export const GROK_TRANSCRIPT_RE = /\/sessions\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/updates\.jsonl$/i;

/** True when `p` is a Grok session's `updates.jsonl` (lexically; nothing is stat'ed). */
export function isGrokTranscriptPath(p: unknown): p is string {
  return typeof p === 'string' && GROK_TRANSCRIPT_RE.test(p);
}
