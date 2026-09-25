// The context an inbox item carries (DESIGN §6.8 Inbox): what Claude last said, and the session's latest tool calls ("In this
// session"). Both are read from the session's own transcript items, which each client already holds for the session on screen — the
// desktop from its session store, the phone from the one `conversations.open` it makes per card (docs/REMOTE.md §2.4).
//
// Pure TS: no node, no electron, no React.

import type { ChatItem } from '../chat';
import { TASK_TOOLS, type ToolItem } from '../transcript/tools';

/**
 * The most recent non-empty assistant text in the transcript: the plan Claude wrote right before ExitPlanMode (TF: the tool input
 * carries no plan), or "the last thing Claude said". `topLevelOnly` skips subagent output (items with a parentToolUseId): an inbox
 * shows what Claude said in the session, not what one of its agents said.
 */
export function latestAssistantText(items: readonly ChatItem[] | undefined, o: { topLevelOnly?: boolean } = {}): string {
  if (!items) return '';
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind !== 'assistant_text' || !it.text.trim()) continue;
    if (o.topLevelOnly && it.parentToolUseId) continue;
    return it.text;
  }
  return '';
}

/** Top-level tool calls, oldest first, without task bookkeeping and without the call the pending request is about. */
export function digestTools(items: readonly ChatItem[], excludeToolUseId?: string): ToolItem[] {
  return items.filter((i): i is ToolItem => i.kind === 'tool_use' && !i.parentToolUseId && !TASK_TOOLS.has(i.name) && i.toolUseId !== excludeToolUseId);
}
