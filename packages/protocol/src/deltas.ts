// Append deltas for a streaming transcript (docs/REMOTE.md §2.4 step 3). Pure TS.
//
// A streaming `assistant_text` resends its whole text on every flush, which is quadratic in bytes over a phone link. Per connection,
// remember the text last sent for an item and send only what was added.
//
// The `startsWith` guard is load-bearing, not caution. `transcript/reducer.ts` rewrites item text wholesale in several places (a
// committed frame replaces the streamed text; a record rebuild re-sets it) and `withoutStreaming` changes the item's *shape* by
// dropping `streaming`. So an append is emitted only when the previous text is a prefix of the new one AND every other field of the
// item is unchanged; anything else sends the whole item. The expander turns deltas back into an ordinary `session.items` event before
// app code sees one, and a test asserts that expansion is byte-identical — compression must never leak upward into a second contract.

import type { ChatItem } from '@shared/chat';
import { canonicalJson } from '@shared/permissions';
import type { SessionItemsEvent } from './coalesce';
import type { ItemDelta, ItemsBody } from './frames';

/** Only these two kinds ever stream text, so only these two can append. */
type TextItem = Extract<ChatItem, { kind: 'assistant_text' | 'thinking' }>;

function isTextItem(item: ChatItem): item is TextItem {
  return item.kind === 'assistant_text' || item.kind === 'thinking';
}

/** Everything about the item except its text, canonically: two items with the same signature differ only in `text`. */
function shapeOf(item: TextItem): string {
  const rest: Record<string, unknown> = { ...item };
  delete rest.text;
  return canonicalJson(rest);
}

interface Remembered {
  text: string;
  shape: string;
}

/**
 * Per-connection encoder. It remembers only the streamed text and shape of text items — not whole items — so a long history costs
 * kilobytes of bookkeeping rather than megabytes.
 */
export class DeltaEncoder {
  private readonly sent = new Map<string, Map<string, Remembered>>();

  /** The `items` frame body for one `session.items` event. */
  encode(e: SessionItemsEvent): ItemsBody {
    const known = e.reset === true ? new Map<string, Remembered>() : (this.sent.get(e.conversationId) ?? new Map<string, Remembered>());
    if (e.reset === true) this.sent.set(e.conversationId, known);
    else if (!this.sent.has(e.conversationId)) this.sent.set(e.conversationId, known);

    for (const id of e.removedIds ?? []) known.delete(id);

    const deltas: ItemDelta[] = e.items.map((item) => {
      if (!isTextItem(item)) {
        known.delete(item.id);                                  // an id that stopped being a text item can never append again
        return { op: 'put', item };
      }
      const shape = shapeOf(item);
      const prev = known.get(item.id);
      known.set(item.id, { text: item.text, shape });
      if (prev && prev.shape === shape && item.text.length > prev.text.length && item.text.startsWith(prev.text)) {
        return { op: 'append', id: item.id, add: item.text.slice(prev.text.length) };
      }
      return { op: 'put', item };
    });

    const out: ItemsBody = { conversationId: e.conversationId, deltas };
    if (e.reset === true) out.reset = true;
    if (e.removedIds !== undefined) out.removedIds = e.removedIds;
    if (e.earlier !== undefined) out.earlier = e.earlier;
    return out;
  }

  /** Forgets one conversation (the device stopped subscribing to it). */
  forget(conversationId: string): void {
    this.sent.delete(conversationId);
  }

  /** Forgets everything. A new connection starts from scratch: append deltas are per-connection state, never replayed. */
  clear(): void {
    this.sent.clear();
  }
}

export interface ExpandedItems {
  event: SessionItemsEvent;
  /**
   * An append arrived for an item this connection does not hold, which can only mean state was lost. The delta is skipped (nothing is
   * fabricated) and the caller re-opens the conversation.
   */
  resync?: true;
}

/** Per-connection expander: `ItemDelta[]` back to the `session.items` event the Mac had. */
export class DeltaExpander {
  private readonly held = new Map<string, Map<string, ChatItem>>();

  expand(body: ItemsBody): ExpandedItems {
    let known = this.held.get(body.conversationId);
    if (!known || body.reset === true) {
      known = new Map<string, ChatItem>();
      this.held.set(body.conversationId, known);
    }
    for (const id of body.removedIds ?? []) known.delete(id);

    const items: ChatItem[] = [];
    let resync = false;
    for (const d of body.deltas) {
      if (d.op === 'put') {
        known.set(d.item.id, d.item);
        items.push(d.item);
        continue;
      }
      const prev = known.get(d.id);
      if (!prev || !isTextItem(prev)) {
        resync = true;
        continue;
      }
      // Spread first, so the rebuilt item keeps the original's key order and `text` stays in its original position: that is what
      // makes the expansion byte-identical and not merely deep-equal.
      const next: ChatItem = { ...prev, text: prev.text + d.add };
      known.set(next.id, next);
      items.push(next);
    }

    // Built in MuxEvent's own field order (shared/ipc.ts), so the JSON of an expanded event equals the JSON of the original.
    const event: SessionItemsEvent = { type: 'session.items', conversationId: body.conversationId, items };
    if (body.reset === true) event.reset = true;
    if (body.removedIds !== undefined) event.removedIds = body.removedIds;
    if (body.earlier !== undefined) event.earlier = body.earlier;
    return resync ? { event, resync: true } : { event };
  }

  forget(conversationId: string): void {
    this.held.delete(conversationId);
  }

  clear(): void {
    this.held.clear();
  }
}
