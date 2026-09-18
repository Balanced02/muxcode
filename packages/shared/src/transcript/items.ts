// The transcript item list of one conversation: upsert by id, removals, and one `session.items` event applied on top (docs/
// ARCHITECTURE.md §3, §4 `session.items`). Pure.
//
// Extracted from the renderer's sessionStore so that every client keeps the same list: the desktop store, the mobile app and the
// relay's tools all fold `session.items` the same way, and a fix here cannot land on one side only (docs/REMOTE.md §7).

import type { ChatItem } from '../chat';
import type { EarlierHistory } from '../ipc';

/** An item list and its id -> position index. Returned unchanged (same array identities) when an update changes nothing. */
export interface ItemList {
  items: ChatItem[];
  /** Item id -> position in `items`. */
  index: Record<string, number>;
}

/** The part of a store entry `applyItemsEvent` reads: its list, and the older history not loaded yet. */
export interface ItemsEntry extends ItemList {
  earlier?: EarlierHistory;
}

/** One `session.items` event, without its conversation id. */
export interface ItemsUpdate {
  items: ChatItem[];
  reset?: boolean;
  removedIds?: string[];
}

/**
 * Upsert `updates` into `items` by id (pure). An existing id is replaced in place (same position, e.g. a streaming block that
 * is committed); a new id is appended. Duplicate ids inside `updates` collapse to the last one. `reset` replaces everything.
 * Returns the same arrays when nothing changed.
 */
export function upsertItems(items: ChatItem[], index: Record<string, number>, updates: ChatItem[], reset = false): ItemList {
  if (reset) {
    const next: ChatItem[] = [];
    const nextIndex: Record<string, number> = {};
    for (const item of updates) {
      const at = nextIndex[item.id];
      if (at !== undefined) next[at] = item;
      else {
        nextIndex[item.id] = next.length;
        next.push(item);
      }
    }
    return { items: next, index: nextIndex };
  }
  if (updates.length === 0) return { items, index };
  let next: ChatItem[] | null = null;
  let nextIndex: Record<string, number> | null = null;
  for (const item of updates) {
    const list = next ?? items;
    let at: number | undefined = (nextIndex ?? index)[item.id];
    // An index entry that no longer points at its item (stale) is resolved by a scan, so ids stay unique.
    if (at !== undefined && list[at]?.id !== item.id) {
      const found = list.findIndex((x) => x.id === item.id);
      at = found >= 0 ? found : undefined;
      nextIndex ??= { ...index };
      if (at === undefined) delete nextIndex[item.id];
      else nextIndex[item.id] = at;
    }
    if (at !== undefined) {
      if (list[at] === item) continue;
      next ??= [...items];
      next[at] = item;
    } else {
      next ??= [...items];
      nextIndex ??= { ...index };
      nextIndex[item.id] = next.length;
      next.push(item);
    }
  }
  return next || nextIndex ? { items: next ?? items, index: nextIndex ?? index } : { items, index };
}

/** Drops `ids` from `items` (pure). Returns the same arrays when none of them is present. */
export function removeItems(items: ChatItem[], index: Record<string, number>, ids: readonly string[] | undefined): ItemList {
  if (!ids?.length) return { items, index };
  const gone = new Set(ids);
  if (!items.some((i) => gone.has(i.id))) return { items, index };
  const next = items.filter((i) => !gone.has(i.id));
  const nextIndex: Record<string, number> = {};
  next.forEach((item, i) => {
    nextIndex[item.id] ??= i;
  });
  return { items: next, index: nextIndex };
}

/**
 * One `session.items` event on top of an entry: removals, then the upsert. While older history is not loaded (`earlier`), an update for
 * an id the entry does not hold that is older than its first item belongs to that unloaded part (main has it; loadEarlier returns it)
 * and is not appended at the end.
 */
export function applyItemsEvent(entry: ItemsEntry, u: ItemsUpdate): ItemList {
  if (u.reset) return upsertItems([], {}, u.items, true);
  const removed = removeItems(entry.items, entry.index, u.removedIds);
  let updates = u.items;
  const firstTs = removed.items[0]?.ts;
  if (entry.earlier && firstTs !== undefined) {
    updates = updates.filter((it) => removed.index[it.id] !== undefined || it.ts >= firstTs);
  }
  return upsertItems(removed.items, removed.index, updates);
}
