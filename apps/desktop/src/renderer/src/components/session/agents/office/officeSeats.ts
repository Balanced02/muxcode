// Who gets a desk in the Night shift office (DESIGN §6.1 "Agents view styles"). Pure: no three, no React.
//
// The room holds at most OFFICE_MAX_DESKS desks — fewer on a narrow stage, where eight would each be too small to read
// (deskCapacity) — and every desk has a real agent at it: there are never empty or fake desks. When a scope has more agents than
// that, the ones doing something take the desks first — working, then about to start, then failed (so a failure stays in view),
// then finished — and the rest are listed honestly behind "+N more agents" (OfficeHud), each one a click away from its Graph
// monitor. An agent that keeps its desk keeps the same seat across updates, equals do not swap desks on every update, the agent
// being watched in the close-up never loses its desk, and a freed seat goes to the next agent in display order.

import type { AgentNode, NodeState } from '@shared/agents/viewModel';

export const OFFICE_MAX_DESKS = 8;
/** Stage pixels a desk needs to read (its monitor, figure and tag); a narrower stage holds fewer desks. */
export const DESK_STAGE_PX = 150;
const MIN_DESKS = 3;

/**
 * How many desks a stage `width` px wide holds: 8 in a wide main column, fewer in a narrow one (a 990 px column holds 6), never
 * fewer than 3. The agents beyond it are listed behind "+N more agents", exactly as past 8 — never shrunk to unreadable desks.
 */
export function deskCapacity(width: number): number {
  if (!(width > 0)) return OFFICE_MAX_DESKS;
  return Math.max(MIN_DESKS, Math.min(OFFICE_MAX_DESKS, Math.floor((width - 48) / DESK_STAGE_PX)));
}

const PRIORITY: Record<NodeState, number> = {
  working: 0, thinking: 0, quiet: 0, wrapping: 0, paused: 0,
  queued: 1, starting: 1,
  failed: 2,
  done: 3, cached: 3,
  unfinished: 4, stopped: 4, ended: 4,
};

/** Lower comes first: live > queued / starting > failed > done / cached > halted. */
export function seatPriority(state: NodeState): number {
  return PRIORITY[state];
}

export interface SeatAssignment {
  /** Node key → seat index (0 = leftmost desk). */
  seats: Map<string, number>;
  /** Node key per seat index. */
  order: string[];
  /** Agents without a desk, in display order. */
  hidden: AgentNode[];
  deskCount: number;
}

/**
 * Seats for `nodes` (in display order). The top `capacity` (at most OFFICE_MAX_DESKS) get desks, ranked by priority, then — so the
 * room does not reshuffle on every update — whether the agent already had a desk in `prev`, then display order. `pinned` (the
 * agent whose close-up is open) always gets one: finishing while someone watches it must not pull the desk out from under them. A
 * node that had a seat in `prev` below the new desk count keeps that seat; the free seats fill with the rest in display order.
 */
export function assignSeats(
  nodes: readonly AgentNode[],
  prev?: ReadonlyMap<string, number>,
  capacity: number = OFFICE_MAX_DESKS,
  pinned?: string,
): SeatAssignment {
  const cap = Math.max(1, Math.min(OFFICE_MAX_DESKS, Math.floor(capacity)));
  const seated = (n: AgentNode) => (prev?.has(n.key) ? 0 : 1);
  const ranked = nodes
    .map((n, i) => ({ n, i }))
    .sort(
      (a, b) =>
        Number(b.n.key === pinned) - Number(a.n.key === pinned)
        || seatPriority(a.n.state) - seatPriority(b.n.state)
        || seated(a.n) - seated(b.n)
        || a.i - b.i,
    );
  const shown = new Set(ranked.slice(0, cap).map((r) => r.n.key));
  const deskCount = shown.size;
  const order: (string | undefined)[] = new Array(deskCount).fill(undefined);
  const seats = new Map<string, number>();

  // Keep the seats agents already had (display order decides a clash, which only a shrinking room can cause).
  for (const n of nodes) {
    if (!shown.has(n.key)) continue;
    const s = prev?.get(n.key);
    if (s == null || s < 0 || s >= deskCount || order[s] !== undefined) continue;
    order[s] = n.key;
    seats.set(n.key, s);
  }
  let free = 0;
  for (const n of nodes) {
    if (!shown.has(n.key) || seats.has(n.key)) continue;
    while (order[free] !== undefined) free++;
    order[free] = n.key;
    seats.set(n.key, free);
  }
  return {
    seats,
    order: order as string[],
    hidden: nodes.filter((n) => !shown.has(n.key)),
    deskCount,
  };
}
