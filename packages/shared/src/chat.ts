// Chat items rendered by the transcript view (docs/ARCHITECTURE.md §3). Pure TS.

/**
 * `structuredTruncated`: the structured result (`tool_use_result`) was larger than MAX_STRUCTURED_CHARS (~64 KB) and was trimmed to its
 * small fields (or dropped); `text` is unaffected (it has its own cap, `truncated`).
 */
export interface ToolResultView {
  text: string; isError: boolean; truncated?: boolean; structured?: unknown; structuredTruncated?: boolean;
  /** Images the tool returned (screenshots), in order; `src` is a URL the renderer can load (main: muxcode-image://, mock: data:). */
  images?: ToolResultImage[];
  /**
   * The call moved to the background mid-run so a person's message could reach Claude (2.1.292 send now, TF 5.4): a Bash's
   * `backgroundedToDeliverMessage`, or an Agent launch after its task moved. Not finished, not interrupted: shown "Moved to background".
   */
  movedToBackground?: boolean;
}
export interface ToolResultImage { src: string; mediaType: string }
export type ChatItem =
  | { kind: 'user'; id: string; text: string; imageCount?: number; ts: number; segmentIndex: number; synthetic?: boolean;
      handoffSummary?: boolean }   // first user message of a `summary` segment: rendered as a collapsed "Handoff summary" card
  | { kind: 'assistant_text'; id: string; messageId?: string; text: string; streaming?: boolean; ts: number; segmentIndex: number; parentToolUseId?: string | null }
  | { kind: 'thinking'; id: string; text: string; streaming?: boolean; ts: number; segmentIndex: number; parentToolUseId?: string | null }
  | { kind: 'tool_use'; id: string; toolUseId: string; name: string; input: unknown;
      status: 'running' | 'done' | 'error' | 'denied'; result?: ToolResultView;
      parentToolUseId?: string | null; ts: number; segmentIndex: number }
  | { kind: 'system_note'; id: string; level: 'info' | 'warn' | 'error'; text: string; ts: number; segmentIndex: number;
      markdown?: boolean }   // the text is Markdown: a local slash command's output (/context, /usage; TF 5.6)
  | { kind: 'compact_boundary'; id: string; ts: number; preTokens?: number; segmentIndex: number }
  | { kind: 'limit'; id: string; block: import('./models').LimitBlock; ts: number; segmentIndex: number }
  // `cleared`: the seam is a context clear, not an account handoff (§5.8d). Both accounts are the same one, and every renderer reads
  // this flag rather than comparing them, so the divider says "Context cleared" instead of naming a switch that did not happen.
  | { kind: 'account_switch'; id: string; fromAccountId: string; toAccountId: string; ts: number; segmentIndex: number; cacheCreationTokens?: number;
      handoffMode?: import('./models').HandoffMode; cleared?: true }
  | { kind: 'turn_result'; id: string; durationMs?: number; costUsd?: number; isError: boolean; ts: number; segmentIndex: number };
