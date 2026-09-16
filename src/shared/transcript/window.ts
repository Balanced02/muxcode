// History windows (docs/ARCHITECTURE.md §3 derived views, §4 conversations.open `limit` / loadEarlier). Pure.
// A long conversation is sent to the renderer newest page first; older pages follow on "Load earlier". A page never separates a
// subagent's items from the Task/Agent tool card they nest under, and the part before a page is summarised (EarlierHistory) so the
// message count and the task checklist stay exact.

import type { ChatItem } from '../chat';
import type { EarlierHistory } from '../ipc';

/** Items per page sent to the renderer (conversations.open `limit`, loadEarlier default). */
export const HISTORY_PAGE_ITEMS = 300;

/** "14 messages": human prompts plus top-level assistant text blocks. */
export function countMessages(items: readonly ChatItem[], end: number = items.length): number {
  let n = 0;
  for (let i = 0; i < end && i < items.length; i++) {
    const it = items[i]!;
    if (it.kind === 'user' && !it.synthetic) n++;
    else if (it.kind === 'assistant_text' && !it.parentToolUseId) n++;
  }
  return n;
}

/**
 * The task tool calls of `items[0..end)` that tasksFromItems needs to reproduce the task state together with any later items: every
 * top-level TaskCreate / TaskUpdate, and the newest top-level TodoWrite (an older TodoWrite never decides).
 */
export function taskSeed(items: readonly ChatItem[], end: number = items.length): ChatItem[] {
  const tasks: number[] = [];
  let todo = -1;
  for (let i = 0; i < end && i < items.length; i++) {
    const it = items[i]!;
    if (it.kind !== 'tool_use' || it.parentToolUseId) continue;
    if (it.name === 'TaskCreate' || it.name === 'TaskUpdate') tasks.push(i);
    else if (it.name === 'TodoWrite') todo = i;
  }
  if (todo >= 0) tasks.push(todo);
  return tasks.sort((a, b) => a - b).map((i) => items[i]!);
}

/** EarlierHistory of `items[0..start)`; undefined when start is 0. */
export function earlierHistory(items: readonly ChatItem[], start: number): EarlierHistory | undefined {
  if (start <= 0) return undefined;
  return { count: start, messages: countMessages(items, start), taskItems: taskSeed(items, start) };
}

/**
 * The page of `items` that ends before index `end` (exclusive): at most `limit` items, extended backwards so that (1) every subagent
 * item's parent tool call (and its parent, for nested agents) is on the page, and (2) the page starts at the turn's user message when
 * that is at most a quarter page further back. `earlier` describes what is left before the page.
 */
export function historyWindow(items: readonly ChatItem[], end: number, limit: number = HISTORY_PAGE_ITEMS): { items: ChatItem[]; earlier?: EarlierHistory } {
  const stop = Math.max(0, Math.min(Math.floor(end), items.length));
  const size = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : HISTORY_PAGE_ITEMS;
  let start = Math.max(0, stop - size);
  if (start > 0) {
    const toolIndex = new Map<string, number>();
    for (let i = 0; i < stop; i++) {
      const it = items[i]!;
      if (it.kind === 'tool_use') toolIndex.set(it.toolUseId, i);
    }
    /** Moves `from` back until no item on the page hangs under a tool call before it. */
    const withParents = (from: number): number => {
      let s = from;
      for (let changed = true; changed && s > 0;) {
        changed = false;
        for (let i = s; i < stop; i++) {
          const parent = parentOf(items[i]!);
          const at = parent ? toolIndex.get(parent) : undefined;
          if (at !== undefined && at < s) {
            s = at;
            changed = true;
          }
        }
      }
      return s;
    };
    start = withParents(start);
    // Start at the beginning of the turn when it is close.
    const reach = Math.floor(size / 4);
    for (let i = start; i >= 0 && start - i <= reach; i--) {
      if (items[i]!.kind === 'user') {
        start = withParents(i);
        break;
      }
    }
  }
  return { items: items.slice(start, stop), earlier: earlierHistory(items, start) };
}

function parentOf(item: ChatItem): string | undefined {
  return 'parentToolUseId' in item && item.parentToolUseId ? item.parentToolUseId : undefined;
}
