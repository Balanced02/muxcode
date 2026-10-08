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

/** 8 fps on the transcript of the conversation the phone is looking at. */
export const FLUSH_FOCUSED_MS = 125;
/** Transcript and terminal bytes for a conversation the phone is NOT looking at: once a second is enough. */
export const FLUSH_OTHER_MS = 1_000;
/**
 * The `live` lane's own cadence, whatever the phone has on screen. It is deliberately NOT paced by the focus: the screen where the
 * owner watches status — the Sessions list, the Approvals inbox — is precisely the screen with no conversation focused, so pacing
 * the whole device off the focus gave the badges and the lists the slowest cadence in the pipeline, at exactly the wrong moment.
 *
 * 125 ms and not more, because a longer window would merge nothing: every event on this lane is already rate-limited where it is
 * produced — `summaries.changed` by SUMMARIES_DEBOUNCE_MS (500 ms), `usage.changed` by its own emit throttle on top of a
 * three-minute probe spacing, `session.state` at lifecycle boundaries only — so no window below 500 ms can coalesce two of
 * anything, and every millisecond of it is latency bought for nothing. An event that is not throttled at its source does not
 * belong on this lane.
 */
export const FLUSH_LIVE_MS = 125;
/** Queue depth backs a lane off to AT LEAST this. A floor on the interval, never a speed-up (see `flushIntervalFor`). */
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
 * Four events are dropped for every device, always: `menu` (a native menu click means nothing remotely), `session.open` and
 * `routines.open` (a notification clicked on the Mac is the Mac's own navigation — the phone shows what its owner is holding) and
 * `login.changed` (it carries a sign-in URL a phone may never act on — sign-in is `never` in the policy). So are the session windows'
 * four (ARCHITECTURE §5.10): `windows.changed`, `window.navigate` and `window.quitRefused` are the Mac's own windows, and `settings.changed` is
 * how one Mac window tells the others; a phone reads settings with `app:getInfo`.
 */
export function filterEvent(e: MuxEvent, sub: Subscription): MuxEvent | undefined {
  const low = sub.lowData === true;
  switch (e.type) {
    case 'menu':
    case 'session.open':
    case 'routines.open':
    case 'login.changed':
    case 'windows.changed':
    case 'window.navigate':
    case 'window.quitRefused':
    case 'settings.changed':
      return undefined;
    // The listener's own state — which devices are paired, what they may do, whether a pairing window is open. The whole `remote`
    // group is `never` in the policy, so a phone can neither read nor change any of it (REMOTE.md §1.4).
    case 'remote.state':
      return undefined;
    // Computer control's helper, permissions and lock (ARCHITECTURE §5.21): set up and changed only at the Mac. A session's own computer
    // state travels inside `session.state` (LiveSessionState.computer, no pixels), which is what a phone's Stop needs.
    case 'computer.state':
      return undefined;

    case 'session.items':
      // Under lowData only the focused conversation streams; the warm "one previous" conversation waits for a re-open.
      return (low ? sub.focus === e.conversationId : subscribed(sub, e.conversationId)) ? e : undefined;
    case 'session.background':
      return !low && subscribed(sub, e.conversationId) ? e : undefined;
    // Produced while ANY view watches (conversations:watchAgents) — a Mac window's Agents tab too — so being subscribed to the
    // conversation is not asking for it: a device gets it only for the conversations it names in `agents`, as git.changed goes by
    // `cwds`. Up to 4 a second of previews per conversation, a few hundred KB each at the cap, is not a side effect to put on a
    // phone's link; and never under lowData, which exists to hold exactly this back.
    case 'session.agentActivity':
      return !low && (sub.agents?.includes(e.conversationId) ?? false) ? e : undefined;

    case 'terminal.data':
      return !low && (sub.terminals?.includes(e.terminalId) ?? false) ? e : undefined;
    case 'terminal.exit':
    case 'terminal.limit':
    case 'terminal.typedIn':
      return (sub.terminals?.includes(e.terminalId) ?? false) ? e : undefined;

    case 'git.changed':
      return (sub.cwds?.includes(e.cwd) ?? false) ? e : undefined;

    case 'activity.added':
    case 'browser.status':
      return low ? undefined : e;

    // The browser mirror stays on the Mac (§5.19a). `browser:openProfile` is already `never` because showing a profile window would show
    // a Chrome signed in to the owner's sites; these frames ARE that window, as pixels, and a phone asked for none of it. Sending them
    // would also put a megabyte a minute of JPEG on a link sized for transcripts. If the phone ever wants a browser view it is its own
    // decision, in REMOTE.md, with its own capability — not a side effect of the desktop panel.
    // The in-app browser's cursor, favicons and B9 activity are desktop only too: the activity names the site the agent is on and the
    // phone asked for none of it (its channels are `never` in policy.ts).
    case 'browser.view':
    case 'browser.frame':
    case 'browser.cursor':
    case 'browser.favicon':
    case 'browser.activity':
      return undefined;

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
    case 'session.agentActivity':   // replace semantics: the newest list for a conversation is all a device needs
      return `${e.type}:${e.type === 'session.state' ? e.state.conversationId : e.conversationId}`;
    case 'conversation.updated':
      return `conversation.updated:${e.conversation.id}`;
    case 'terminal.data':
    case 'terminal.exit':
    case 'terminal.limit':
    case 'terminal.typedIn':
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

  /** Whether a conversation is owed a `resync`, so a caller that owns the clock knows the live lane has work without walking a map. */
  get resyncsPending(): boolean {
    return this.resyncs.size > 0;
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
        // The merged chunk ends where the later one does, so it carries the later offset (ARCHITECTURE §4 `terminal.data`): a reader
        // that skips what a snapshot already holds must never skip bytes this frame adds.
        const { offset: _first, ...rest } = pending;
        void _first;
        this.keyed.set(key, { ...rest, data: pending.data + e.data, ...(e.offset !== undefined ? { offset: e.offset } : {}) });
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

  /**
   * Everything pending for `lanes` (all of them when omitted), in lane order (ctrl, rpc, live, bulk, term, blob), stable within a
   * lane. Clears only what it returned: the two clocks of REMOTE.md §2.4 step 2 drain different lanes, and a live flush must leave a
   * pending transcript exactly where it is — taking it out and putting it back would re-run `ItemsCoalescer`'s MAX_PENDING_ITEMS test
   * against the merged set and ask for a resync nothing needed.
   */
  flush(lanes?: readonly Lane[]): MuxEvent[] {
    const wanted = lanes === undefined ? undefined : new Set<Lane>(lanes);
    const out: { e: MuxEvent; rank: number; at: number }[] = [];
    for (const [key, e] of this.keyed) {
      const lane = laneForEvent(e);
      if (wanted && !wanted.has(lane)) continue;
      out.push({ e, rank: LANE_RANK[lane], at: this.arrival.get(key) ?? 0 });
      this.keyed.delete(key);          // deleting while iterating a Map is defined, and insertion order is kept
      this.arrival.delete(key);
    }
    if (!wanted || wanted.has('bulk')) {
      for (const [conversationId, c] of this.items) {
        const key = `session.items:${conversationId}`;
        const merged = c.flush();
        if (merged) out.push({ e: merged, rank: LANE_RANK[laneForEvent(merged)], at: this.arrival.get(key) ?? 0 });
        this.arrival.delete(key);
      }
      this.items.clear();
    }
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

/**
 * The flush interval for one lane, given what the device is doing — or FLUSH_PAUSED_MS (0) for a lane that must not flush at all.
 *
 * `ctrl` and `rpc` ride the live clock: a `resync` says "what you hold is wrong, re-open it", which must not wait behind the
 * transcript it invalidates.
 *
 * `strained` is a FLOOR rather than an override. Applied as a replacement it was a speed-up for the one screen that mattered: 500 ms
 * is a back-off from FLUSH_FOCUSED_MS (125), but against the 1 s a list-watching phone used to get it made a congested link update
 * the Sessions list twice as fast as an idle one — the branch named "backoff" was the fastest cadence such a phone could obtain.
 */
export function flushIntervalFor(lane: Lane, o: { focused: boolean; backgrounded?: boolean; strained?: boolean }): number {
  let base: number;
  switch (lane) {
    case 'ctrl':
    case 'rpc':
    case 'live':
      base = FLUSH_LIVE_MS;
      break;
    default:
      if (o.backgrounded === true) return FLUSH_PAUSED_MS;
      base = o.focused ? FLUSH_FOCUSED_MS : FLUSH_OTHER_MS;
  }
  return o.strained === true ? Math.max(base, FLUSH_BACKOFF_MS) : base;
}
