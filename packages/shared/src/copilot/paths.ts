// Copilot session paths every side can test without node imports (docs/ARCHITECTURE.md §2e). Pure TS.
//
// A Copilot session's persisted ACP stream is MuxCode's own file, not Copilot's session-state:
// `<COPILOT_HOME|~/.copilot>/muxcode-sessions/<cwd segment>/<session id>/updates.jsonl`. The cwd segment is
// encodeURIComponent(cwd), or a sha256 hex when that encoding is over 200 bytes (main/copilot/paths.ts). The session id is the
// server's, made one path segment with encodeURIComponent — Copilot's ids are not known to be UUIDs. A Claude transcript never ends in
// `updates.jsonl`. A Grok one ends in `/sessions/<dir>/<uuid>/updates.jsonl`; `muxcode-sessions` is `-sessions/`, not `/sessions/`, so
// the two tests cannot both match. ConversationStore ties `Segment.provider` to this test.

/** `/muxcode-sessions/<one dir>/<one id>/updates.jsonl` at the end of a path. The id is not required to be a UUID. */
export const COPILOT_TRANSCRIPT_RE = /\/muxcode-sessions\/[^/]+\/[^/]+\/updates\.jsonl$/i;

/** True when `p` is a Copilot session's MuxCode-owned `updates.jsonl` (lexically; nothing is stat'ed). */
export function isCopilotTranscriptPath(p: unknown): p is string {
  return typeof p === 'string' && COPILOT_TRANSCRIPT_RE.test(p);
}
