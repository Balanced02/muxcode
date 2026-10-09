// "Cleared today" (DESIGN §6.8 Inbox): the decisions made in an inbox today, newest first. Main keeps no decision log, so each client
// keeps its own record — the desktop in the window's localStorage (missionStore), the phone in memory for as long as the app runs
// (docs/REMOTE.md §7) — and each lists only what IT cleared. Pure: parsing is lenient (a hand-edited or older value drops the entries
// it cannot read), and every read filters to the local day, so yesterday falls away at midnight.

export type ClearedVerb =
  | 'Allowed' | 'Always allowed' | 'Allowed for this session' | 'Denied' | 'Denied with note' | 'Approved plan' | 'Kept planning'
  | 'Answered' | 'Skipped' | 'Resume scheduled' | 'Dismissed' | 'Committed' | 'Archived' | 'Replied'
  /** The session moved to another account (the phone's limit card; the desktop records a continue as its handoff's own notice). */
  | 'Continued'
  /**
   * The phone's time-limit card (docs/REMOTE.md §7.1): the restart message went to Claude ("Ask Claude to start it again"), or the
   * command was put away on this phone ("Leave it stopped", "Let it stop"). A client that does not know them drops them when it parses.
   */
  | 'Asked Claude' | 'Left stopped';

export const CLEARED_VERBS: readonly ClearedVerb[] = [
  'Allowed', 'Always allowed', 'Allowed for this session', 'Denied', 'Denied with note', 'Approved plan', 'Kept planning', 'Answered',
  'Skipped', 'Resume scheduled', 'Dismissed', 'Committed', 'Archived', 'Replied', 'Continued', 'Asked Claude', 'Left stopped',
];

export interface ClearedEntry {
  id: string;
  /** Epoch ms. */
  at: number;
  conversationId: string;
  title: string;
  verb: ClearedVerb;
  /** "Bash", "Edit" (a permission). */
  tool?: string;
  /** "npm run migrate:berths", "3 files". */
  target?: string;
}

export const CLEARED_CAP = 200;

/** Local midnight of the day `now` falls in. */
export function startOfLocalDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Entries from today (local), newest first. */
export function todayEntries(list: readonly ClearedEntry[], now: number): ClearedEntry[] {
  const start = startOfLocalDay(now);
  return list.filter((e) => e.at >= start && e.at <= now + 60_000).sort((a, b) => b.at - a.at);
}

const isVerb = (v: unknown): v is ClearedVerb => typeof v === 'string' && (CLEARED_VERBS as readonly string[]).includes(v);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** The stored log, leniently: bad JSON gives [], malformed entries are dropped, only today's are kept. */
export function parseClearedLog(raw: string | null | undefined, now: number): ClearedEntry[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: ClearedEntry[] = [];
  for (const e of parsed) {
    if (!e || typeof e !== 'object') continue;
    const o = e as Record<string, unknown>;
    const id = str(o.id);
    const conversationId = str(o.conversationId);
    const title = str(o.title);
    if (!id || !conversationId || title === undefined || typeof o.at !== 'number' || !Number.isFinite(o.at) || !isVerb(o.verb)) continue;
    const entry: ClearedEntry = { id, at: o.at, conversationId, title, verb: o.verb };
    const tool = str(o.tool);
    const target = str(o.target);
    if (tool) entry.tool = tool;
    if (target) entry.target = target;
    out.push(entry);
  }
  return todayEntries(out, now).slice(0, CLEARED_CAP);
}

/** Prepend `entry`, keep today's, cap at CLEARED_CAP. */
export function appendCleared(list: readonly ClearedEntry[], entry: ClearedEntry, now: number): ClearedEntry[] {
  return todayEntries([entry, ...list], now).slice(0, CLEARED_CAP);
}
