// Prompt history (ARCHITECTURE §5.18, TF 5.12): what the composer's ↑ / ↓ walk through. Pure rules shared by main (prompts/PromptHistory)
// and the browser mock: which attachments are kept, what counts as a repeat, and the CLI's listing order.

import type { PromptAttachment, PromptHistoryEntry } from './models';

/** Entries kept per project, and listed for ↑ (the CLI reads its newest 100 per project). */
export const PROMPT_HISTORY_PER_PROJECT = 100;
/** A longer message is not kept (a large paste would bloat the file; the CLI moves pastes over 1 KB out of its history too). */
export const PROMPT_HISTORY_MAX_CHARS = 20_000;
const MAX_ATTACHMENTS = 50;
const MAX_PATH_CHARS = 4096;

/** The attachments worth keeping: non-blank path strings with a known kind, de-duplicated by path, at most 50; undefined when none. */
export function promptAttachments(v: unknown): PromptAttachment[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: PromptAttachment[] = [];
  for (const a of v as unknown[]) {
    if (!a || typeof a !== 'object') continue;
    const { path, kind } = a as Record<string, unknown>;
    if (typeof path !== 'string' || !path.trim() || path.length > MAX_PATH_CHARS || (kind !== 'file' && kind !== 'image')) continue;
    if (out.some((x) => x.path === path)) continue;
    out.push({ path, kind });
    if (out.length === MAX_ATTACHMENTS) break;
  }
  return out.length ? out : undefined;
}

/** Same session, text and attachments: sending it again right after is not recorded twice (as the CLI dedupes). */
export function isRepeatOf(previous: PromptHistoryEntry | undefined, next: Pick<PromptHistoryEntry, 'conversationId' | 'text' | 'attachments'>): boolean {
  return !!previous && previous.conversationId === next.conversationId && previous.text === next.text
    && JSON.stringify(previous.attachments ?? []) === JSON.stringify(next.attachments ?? []);
}

/**
 * The ↑ order (as the CLI lists its history): of the project's newest PROMPT_HISTORY_PER_PROJECT entries, this session's first, newest first,
 * then the other sessions', newest first. `entries` is oldest first. Copies.
 */
export function historyOrder(entries: readonly PromptHistoryEntry[], projectId: string, conversationId: string): PromptHistoryEntry[] {
  const newest = entries.filter((e) => e.projectId === projectId).slice(-PROMPT_HISTORY_PER_PROJECT).reverse();
  return [...newest.filter((e) => e.conversationId === conversationId), ...newest.filter((e) => e.conversationId !== conversationId)]
    .map((e) => ({ ...e, ...(e.attachments ? { attachments: e.attachments.map((a) => ({ ...a })) } : {}) }));
}
