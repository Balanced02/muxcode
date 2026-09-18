// The event pipeline's first two stages: which events a device gets, and how they merge while a flush is pending (docs/REMOTE.md §2.4).
// Pure TS, no timers: the caller owns the clock, so the same code runs in main, in a test and in the headless probe.
//
// `SessionManager` already coalesces `session.items` at STREAM_FLUSH_MS (33 ms) and that cadence is untouched. This is the second,
// per-device stage: 125 ms on the focused conversation, 1 s elsewhere, nothing while the phone says it is backgrounded. A merged
// queue is bounded by the number of distinct item ids, and when even that overflows the Mac gives up and asks for a resync, because
// `conversations.open` is always authoritative.

import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';
import { type Lane, type SubscriptionFrame, LANES, laneForEvent } from './frames';

/** 8 fps on the conversation the phone is looking at. */
export const FLUSH_FOCUSED_MS = 125;
/** Everything else: once a second is enough for badges and lists. */
export const FLUSH_OTHER_MS = 1_000;
/** Backs off to this as round-trip time or queue depth grows. */
export const FLUSH_BACKOFF_MS = 500;
/** While the phone reports itself backgrounded only the ctrl and live lanes continue; bulk and term do not flush at all. */
export const FLUSH_PAUSED_MS = 0;

/** Above this many pending items for one conversation, stop merging and ask the phone to re-open it. */
export const MAX_PENDING_ITEMS = 400;

export type SessionItemsEvent = Extract<MuxEvent, { type: 'session.items' }>;

/** What a device asked to be streamed: the `sub` frame's own body, so the filter and the wire cannot drift. */
export type Subscription = SubscriptionFrame;

function subscribed(sub: Subscription, conversationId: string): boolean {
  return sub.focus === conversationId || (sub.also?.includes(conversationId) ?? false);
}

/**
 * The event this device should receive, or undefined when it should not. Scoping happens here rather than in the coalescer so that
 * nothing a device did not ask for ever occupies its queue.
 *
 * Three events are dropped for every device, always: `menu` (a native menu click means nothing remotely), `session.open` (a
 * notification clicked on the Mac is the Mac's own navigation — the phone shows what its owner is holding) and `login.changed`
 * (it carries a sign-in URL a phone may never act on — sign-in is `never` in the policy).
 */
export function filterEvent(e: MuxEvent, sub: Subscription): MuxEvent | undefined {
  const low = sub.lowData === true;
  switch (e.type) {
    case 'menu':
    case 'session.open':
    case 'login.changed':
      return undefined;
    // The listener's own state — which devices are paired, what they may do, whether a pairing window is open. The whole `remote`
    // group is `never` in the policy, so a phone can neither read nor change any of it (REMOTE.md §1.4).
    case 'remote.state':
      return undefined;

    case 'session.items':
      // Under lowData only the focused conversation streams; the warm "one previous" conversation waits for a re-open.
      return (low ? sub.focus === e.conversationId : subscribed(sub, e.conversationId)) ? e : undefined;
    case 'session.background':
      return !low && subscribed(sub, e.conversationId) ? e : undefined;

    case 'terminal.data':
      return !low && (sub.terminals?.includes(e.terminalId) ?? false) ? e : undefined;
    case 'terminal.exit':
    case 'terminal.limit':
      return (sub.terminals?.includes(e.terminalId) ?? false) ? e : undefined;

    case 'git.changed':
      return (sub.cwds?.includes(e.cwd) ?? false) ? e : undefined;

    case 'activity.added':
    case 'browser.status':
      return low ? undefined : e;

    // Always sent: small, and they drive every badge, the Approvals inbox and the session lists.
    case 'session.state':
    case 'notice':
    case 'conversation.updated':
    case 'summaries.changed':
    case 'projects.changed':
    case 'usage.changed':
    case 'accounts.changed':
    case 'routines.changed':
    case 'browser.profiles':
      return e;

    default: {
      // An event type this build does not know: ignored, never fatal (CLAUDE.md). MUX_EVENT_TYPES' exhaustiveness check means a new
      // event in the IPC contract cannot reach here without someone choosing a case above.
      const never: never = e;
      void never;
      return undefined;
    }
  }
}

/**
 * The key an event merges on. Events that are a feed rather than a state (`notice`, `activity.added`) get a unique key from `seq` so
 * they are all kept; everything else replaces the pending one for its subject.
 */
export function coalesceKey(e: MuxEvent, seq: number): string {
  switch (e.type) {
    case 'session.items':
    case 'session.state':
    case 'session.background':
      return `${e.type}:${e.type === 'session.state' ? e.state.conversationId : e.conversationId}`;
    case 'conversation.updated':
      return `conversation.updated:${e.conversation.id}`;
    case 'terminal.data':
    case 'terminal.exit':
    case 'terminal.limit':
      return `${e.type}:${e.terminalId}`;
    case 'git.changed':
      return `git.changed:${e.cwd}`;
    case 'browser.status':
      return `browser.status:${e.status.profileId}`;
    case 'notice':
    case 'activity.added':
      return `${e.type}#${seq}`;
    default:
      return e.type;   // list events replace by type
  }
}

/**
 * The pending `session.items` update for one conversation.
 *
 * Merge rules, in the contract's own semantics: items upsert by id, `removedIds` fold in first and never reorder, and a `reset` is a
 * barrier that discards everything pending and keeps its own `earlier`. This is deliberately NOT the renderer's `applyItemsEvent`
 * (shared/transcript/items.ts): that one applies an update to a *window* of loaded history and drops items outside it, while this one
 * merges updates that have not been sent yet and must not lose any of them.
 */
export class ItemsCoalescer {
  private readonly byId = new Map<string, ChatItem>();
  private readonly removed = new Set<string>();
  private reset = false;
  private earlier: SessionItemsEvent['earlier'];
  private over = false;

  constructor(readonly conversationId: string, private readonly maxItems: number = MAX_PENDING_ITEMS) {}

  /** True once the merged queue grew past its cap: the session sends `resync` and drops the pending items. */
  get overflowed(): boolean {
    return this.over;
  }

  get pending(): number {
    return this.byId.size + this.removed.size;
  }

  add(u: SessionItemsEvent): void {
    if (u.reset === true) {
      this.byId.clear();
      this.removed.clear();
      this.reset = true;
      this.earlier = u.earlier;
      this.over = false;
    } else if (u.earlier !== undefined) {
      this.earlier = u.earlier;
    }
    for (const id of u.removedIds ?? []) {
      this.byId.delete(id);
      // While a reset is pending the whole list is resent, so a removal needs no separate mention.
      if (!this.reset) this.removed.add(id);
    }
    for (const item of u.items) {
      this.removed.delete(item.id);
      this.byId.set(item.id, item);
    }
    if (this.pending > this.maxItems) this.over = true;
  }

  /** The merged update, or undefined when nothing is pending. Clears the pending state. */
  flush(): SessionItemsEvent | undefined {
    if (this.pending === 0 && !this.reset) return undefined;
    const out: SessionItemsEvent = { type: 'session.items', conversationId: this.conversationId, items: [...this.byId.values()] };
    if (this.reset) out.reset = true;
    if (this.removed.size > 0) out.removedIds = [...this.removed];
    if (this.earlier !== undefined) out.earlier = this.earlier;
    this.clear();
    return out;
  }

  clear(): void {
    this.byId.clear();
    this.removed.clear();
    this.reset = false;
    this.earlier = undefined;
    this.over = false;
  }
}

const LANE_RANK: Readonly<Record<Lane, number>> = Object.fromEntries(LANES.map((l, i) => [l, i] as const)) as Record<Lane, number>;

/**
 * The per-device pending map. `add` merges, `flush` returns what to send, in lane order so an approval never leaves before the state
 * that explains it — and never queues behind a transcript.
 */
export class EventCoalescer {
  private readonly items = new Map<string, ItemsCoalescer>();
  private readonly keyed = new Map<string, MuxEvent>();
  private readonly arrival = new Map<string, number>();
  private readonly resyncs = new Set<string>();
  private seq = 0;

  constructor(private readonly maxItems: number = MAX_PENDING_ITEMS) {}

  /** Number of pending keys (a merged queue counts once), for the backpressure heuristic. */
  get size(): number {
    return this.keyed.size + this.items.size;
  }

  add(e: MuxEvent): void {
    const key = coalesceKey(e, this.seq++);
    if (!this.arrival.has(key)) this.arrival.set(key, this.seq);
    if (e.type === 'session.items') {
      // While a resync is owed for this conversation, its updates are dropped: the phone is about to re-open it, and
      // `conversations.open` is authoritative, so merging more bytes in the meantime only costs the link.
      if (this.resyncs.has(e.conversationId)) return;
      let c = this.items.get(e.conversationId);
      if (!c) {
        c = new ItemsCoalescer(e.conversationId, this.maxItems);
        this.items.set(e.conversationId, c);
      }
      c.add(e);
      if (c.overflowed) {
        // Give up on merging rather than grow without bound: the phone re-opens the conversation, which is always authoritative.
        c.clear();
        this.items.delete(e.conversationId);
        this.arrival.delete(key);
        this.resyncs.add(e.conversationId);
      }
      return;
    }
    if (e.type === 'terminal.data') {
      const pending = this.keyed.get(key);
      if (pending && pending.type === 'terminal.data') {
        this.keyed.set(key, { ...pending, data: pending.data + e.data });
        return;
      }
    }
    this.keyed.set(key, e);
  }

  /** Conversations whose merged queue overflowed. The session sends `{t:'resync', conversationId}` for each. */
  takeResyncs(): string[] {
    const out = [...this.resyncs];
    this.resyncs.clear();
    return out;
  }

  /** Everything pending, in lane order (ctrl, rpc, live, bulk, term, blob), stable within a lane. Clears the pending state. */
  flush(): MuxEvent[] {
    const out: { e: MuxEvent; rank: number; at: number }[] = [];
    for (const [key, e] of this.keyed) out.push({ e, rank: LANE_RANK[laneForEvent(e)], at: this.arrival.get(key) ?? 0 });
    for (const [conversationId, c] of this.items) {
      const merged = c.flush();
      if (merged) out.push({ e: merged, rank: LANE_RANK[laneForEvent(merged)], at: this.arrival.get(`session.items:${conversationId}`) ?? 0 });
    }
    this.keyed.clear();
    this.items.clear();
    this.arrival.clear();
    out.sort((a, b) => (a.rank === b.rank ? a.at - b.at : a.rank - b.rank));
    return out.map((o) => o.e);
  }

  clear(): void {
    this.keyed.clear();
    this.items.clear();
    this.arrival.clear();
    this.resyncs.clear();
  }
}

/** The flush interval for a conversation, given what the device is doing. */
export function flushIntervalMs(o: { focused: boolean; backgrounded?: boolean; strained?: boolean }): number {
  if (o.backgrounded === true) return FLUSH_PAUSED_MS;
  if (o.strained === true) return FLUSH_BACKOFF_MS;
  return o.focused ? FLUSH_FOCUSED_MS : FLUSH_OTHER_MS;
}
