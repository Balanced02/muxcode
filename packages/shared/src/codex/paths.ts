// Codex session paths every side can test without node imports (docs/ARCHITECTURE.md §2e). Pure TS.
//
// A Codex session's persisted stream is MuxCode's own file, in MuxCode's own data, as a Copilot session's is:
// `<userData>/codex-sessions/<home key>/<cwd segment>/<thread id>/updates.jsonl`. The rollout Codex writes in its home is Codex's
// (TF 13.2) and its format is not a contract, so MuxCode reads only its own file. `codex-sessions` is `-sessions/`, not `/sessions/`,
// so a Codex path never matches GROK_TRANSCRIPT_RE, and the leading `/codex-` keeps it off COPILOT_TRANSCRIPT_RE.

/** `/codex-sessions/<home key>/<one dir>/<one id>/updates.jsonl` at the end of a path. */
export const CODEX_TRANSCRIPT_RE = /\/codex-sessions\/[0-9a-f]{16}\/[^/]+\/[^/]+\/updates\.jsonl$/i;

/** True when `p` is a Codex session's MuxCode-owned `updates.jsonl` (lexically; nothing is stat'ed). */
export function isCodexTranscriptPath(p: unknown): p is string {
  return typeof p === 'string' && CODEX_TRANSCRIPT_RE.test(p);
}
