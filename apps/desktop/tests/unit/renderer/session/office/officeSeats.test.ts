// Who gets a desk in the Night shift office (DESIGN §6.1 "Agents view styles"): working agents first, then those about to start,
// then failures, then finished work; a seated agent keeps its seat; the agent being watched never loses its desk; the room holds
// what the stage can show (at most eight) and lists the rest honestly — never an empty or fake desk.
import { describe, expect, it } from 'vitest';
import type { AgentNode, NodeState } from '../../../../../src/renderer/src/components/session/agents/agentsViewModel';
import {
  OFFICE_MAX_DESKS, assignSeats, deskCapacity, seatPriority,
} from '../../../../../src/renderer/src/components/session/agents/office/officeSeats';
import { manyAgents, scopeOf } from './fixtures';

/** Seating reads only a node's key and state. */
const node = (key: string, state: NodeState) => ({ key, state }) as AgentNode;

describe('seatPriority', () => {
  it('ranks live > queued / starting > failed > done / cached > halted', () => {
    const order: NodeState[][] = [
      ['working', 'thinking', 'quiet', 'wrapping', 'paused'],
      ['queued', 'starting'],
      ['failed'],
      ['done', 'cached'],
      ['unfinished', 'stopped', 'ended'],
    ];
    order.forEach((group, rank) => {
      for (const s of group) expect(seatPriority(s)).toBe(rank);
    });
  });
});

describe('assignSeats', () => {
  it('seats everyone when they fit, in display order, with no spare desks', () => {
    const nodes = [node('a', 'done'), node('b', 'working'), node('c', 'queued')];
    const s = assignSeats(nodes);
    expect(s.deskCount).toBe(3);
    expect(s.order).toEqual(['a', 'b', 'c']);
    expect(s.hidden).toEqual([]);
    expect([...s.seats]).toEqual([['a', 0], ['b', 1], ['c', 2]]);
  });

  it('gives at most eight desks by priority and lists the rest in display order', () => {
    const nodes = [
      node('done-1', 'done'), node('halt-1', 'stopped'), node('w-1', 'working'), node('q-1', 'queued'), node('f-1', 'failed'),
      node('w-2', 'thinking'), node('c-1', 'cached'), node('w-3', 'quiet'), node('s-1', 'starting'), node('w-4', 'wrapping'), node('done-2', 'done'),
    ];
    const s = assignSeats(nodes);
    expect(s.deskCount).toBe(OFFICE_MAX_DESKS);
    expect(s.order).toHaveLength(8);
    expect(new Set(s.order)).toEqual(new Set(['w-1', 'w-2', 'w-3', 'w-4', 'q-1', 's-1', 'f-1', 'done-1']));
    expect(s.hidden.map((n) => n.key)).toEqual(['halt-1', 'c-1', 'done-2']);
    // Every desk has a real agent at it.
    expect(s.order.every((k) => nodes.some((n) => n.key === k))).toBe(true);
  });

  it('keeps a seated agent in its seat and fills free seats in display order', () => {
    const first = assignSeats([node('a', 'working'), node('b', 'working'), node('c', 'working')]);
    const next = assignSeats([node('new', 'working'), node('c', 'working'), node('a', 'working')], first.seats);
    expect(next.seats.get('a')).toBe(0);
    expect(next.seats.get('c')).toBe(2);
    expect(next.seats.get('new')).toBe(1);
  });

  it('does not reshuffle agents of the same priority: a seated finished agent keeps its desk over an unseated one', () => {
    const nodes = [node('d-0', 'done'), node('d-1', 'done'), node('d-2', 'done')];
    const before = assignSeats(nodes.slice(1), undefined, 2);
    expect(before.order).toEqual(['d-1', 'd-2']);
    const after = assignSeats(nodes, before.seats, 2);
    expect(after.order).toEqual(['d-1', 'd-2']);
    expect(after.hidden.map((n) => n.key)).toEqual(['d-0']);
  });

  it('lets a waiting agent take a finished agent\'s desk, but never the desk of the agent being watched', () => {
    const before = assignSeats([node('a', 'working'), node('b', 'working')], undefined, 2);
    const nodes = [node('a', 'done'), node('b', 'done'), node('q', 'queued')];
    const unpinned = assignSeats(nodes, before.seats, 2);
    expect(unpinned.seats.has('q')).toBe(true);
    const pinned = assignSeats(nodes, before.seats, 2, 'a');
    expect(pinned.seats.get('a')).toBe(0);
    expect(pinned.seats.has('q')).toBe(true);
    expect(pinned.hidden.map((n) => n.key)).toEqual(['b']);
  });

  it('seats a pinned agent that had no desk (the Graph panel was open on it)', () => {
    const nodes = [node('w-1', 'working'), node('w-2', 'working'), node('d', 'done')];
    expect(assignSeats(nodes, undefined, 2).seats.has('d')).toBe(false);
    expect(assignSeats(nodes, undefined, 2, 'd').seats.has('d')).toBe(true);
  });

  it('holds only as many desks as the stage has room for, and lists the rest', () => {
    const s = assignSeats(scopeOf(manyAgents(12)).nodes, undefined, deskCapacity(990));
    expect(s.deskCount).toBe(6);
    expect(s.hidden).toHaveLength(6);
    expect(assignSeats(scopeOf(manyAgents(12)).nodes, undefined, 99).deskCount).toBe(OFFICE_MAX_DESKS);
  });
});

describe('deskCapacity', () => {
  it('fits a desk per 150 px of stage: 8 in a wide column, 6 at 990 px, never fewer than 3', () => {
    expect(deskCapacity(1352)).toBe(8);
    expect(deskCapacity(1590)).toBe(8);
    expect(deskCapacity(990)).toBe(6);
    expect(deskCapacity(852)).toBe(5);
    expect(deskCapacity(520)).toBe(3);
    // Not measured yet: the full room (the first real measurement follows before paint).
    expect(deskCapacity(0)).toBe(OFFICE_MAX_DESKS);
  });
});
