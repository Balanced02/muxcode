// Recent activity feed (docs/ARCHITECTURE.md §5.15, DESIGN §6.4 "Recent activity"). Owns <userData>/activity.json.
// Entries are kept oldest first (by ts) on disk and capped to the newest `max`.

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { ActivityEntry } from '@shared/models';
import type { JsonStore } from '../store/jsonStore';

export interface ActivityFile { version: 1; entries: ActivityEntry[] }   // oldest first on disk

export type NewActivityEntry = Omit<ActivityEntry, 'id' | 'ts'> & { ts?: number };

export interface ActivityLogOptions {
  store: JsonStore<ActivityFile>;
  max?: number;                    // default 500; oldest entries are dropped beyond
  now?: () => number;
  newId?: () => string;
}

export const ACTIVITY_MAX = 500;
export const ACTIVITY_LIST_DEFAULT = 50;

function isEntry(v: unknown): v is ActivityEntry {
  const e = v as Partial<ActivityEntry> | null;
  return !!e && typeof e === 'object' && typeof e.id === 'string' && typeof e.ts === 'number' && Number.isFinite(e.ts)
    && typeof e.kind === 'string' && typeof e.text === 'string';
}

function copyEntry(e: ActivityEntry): ActivityEntry {
  const out: ActivityEntry = { id: e.id, ts: e.ts, kind: e.kind, text: e.text };
  if (e.projectId !== undefined) out.projectId = e.projectId;
  if (e.conversationId !== undefined) out.conversationId = e.conversationId;
  if (e.accountId !== undefined) out.accountId = e.accountId;
  return out;
}

export class ActivityLog extends EventEmitter {   // emits 'added' (ActivityEntry) -> MuxEvent activity.added
  private readonly store: JsonStore<ActivityFile>;
  private readonly max: number;
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(o: ActivityLogOptions) {
    super();
    this.store = o.store;
    this.max = o.max !== undefined && o.max > 0 ? Math.floor(o.max) : ACTIVITY_MAX;
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomUUID;
  }

  /** Loads the store and normalises it: drops malformed entries, sorts by ts, trims to max. */
  async load(): Promise<void> {
    const raw = (await this.store.load()) as unknown;
    const list: unknown[] = raw && typeof raw === 'object' && Array.isArray((raw as ActivityFile).entries) ? (raw as ActivityFile).entries : [];
    const entries = list.filter(isEntry).map(copyEntry);
    const sorted = entries.every((e, i) => i === 0 || entries[i - 1].ts <= e.ts)
      ? entries
      : entries.map((e, i) => [e, i] as const).sort((a, b) => a[0].ts - b[0].ts || a[1] - b[1]).map(([e]) => e);
    const trimmed = sorted.length > this.max ? sorted.slice(sorted.length - this.max) : sorted;
    const normalized: ActivityFile = { version: 1, entries: trimmed };
    // Only schedule a rewrite when normalising changed something.
    if (JSON.stringify(normalized) !== JSON.stringify(raw)) this.store.set(normalized);
  }

  /** Appends (id + ts filled in), trims to max, schedules a save, emits 'added'. */
  add(entry: NewActivityEntry): ActivityEntry {
    const ts = typeof entry.ts === 'number' && Number.isFinite(entry.ts) ? entry.ts : this.now();   // NaN would persist as null and be dropped
    const e = copyEntry({ ...entry, id: this.newId(), ts });
    this.store.update((file) => {
      if (!Array.isArray(file.entries)) file.entries = [];
      const list = file.entries;
      // Keep ts order; the common case (newest) is a plain append.
      let i = list.length;
      while (i > 0 && list[i - 1].ts > e.ts) i--;
      list.splice(i, 0, e);
      if (list.length > this.max) list.splice(0, list.length - this.max);
    });
    const out = copyEntry(e);
    this.emit('added', out);
    return copyEntry(e);
  }

  /** Drops every entry about one conversation (its title is in their text): a session deleted with its transcripts leaves none. */
  forgetConversation(conversationId: string): number {
    const before = (this.store.get().entries ?? []).length;
    this.store.update((file) => {
      if (Array.isArray(file.entries)) file.entries = file.entries.filter((e) => e.conversationId !== conversationId);
    });
    return before - (this.store.get().entries ?? []).length;
  }

  /** activity.list: newest first; default limit 50. */
  list(limit: number = ACTIVITY_LIST_DEFAULT): ActivityEntry[] {
    const n = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : ACTIVITY_LIST_DEFAULT;
    const entries = this.store.get().entries ?? [];
    const out: ActivityEntry[] = [];
    for (let i = entries.length - 1; i >= 0 && out.length < n; i--) out.push(copyEntry(entries[i]));
    return out;
  }

  flush(): Promise<void> {
    return this.store.flush();
  }
}
