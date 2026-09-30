// The parked scope (ARCHITECTURE §5.10 Per window, terminal/parking.ts) against a stand-in TerminalManager: which terminals park, who
// takes them, what a window gets back, and the parked-shell sweep.
import { describe, expect, it } from 'vitest';
import type { LimitBlock, TerminalKind } from '@shared/models';
import { IDLE_TERMINAL_CLOSE_MS } from '@shared/sessionWindows';
import type { HandlerScope, TerminalOwners } from '../../../../src/main/ipc/handlers';
import { createTerminalParking, isRemoteScope, PARKED_OWNER } from '../../../../src/main/terminal/parking';
import type { TerminalTombstone } from '../../../../src/main/terminal/TerminalManager';

const scopeOf = (owner: string): HandlerScope => ({
  owner, released: false, watches: new Map(), agentWatches: new Map(), browserWatches: new Set(), browserSurfaces: new Map(), terminals: new Set(),
  handlers: undefined,
});

const LIMIT: LimitBlock = {
  accountId: 'acc-1', kind: 'five_hour', scope: 'account', resetsAt: 1_900_000_000_000, observedAt: 1_800_000_000_000, source: 'transcript',
} as LimitBlock;

interface Live { kind: TerminalKind; conversationId: string; lastActivityAt: number; closing?: boolean; limit?: LimitBlock; screen: string; offset: number }

/** A TerminalManager as parking sees it: live terminals, tombstones, snapshots, closes. */
function fakeTerminals() {
  const live = new Map<string, Live>();
  const graves = new Map<string, TerminalTombstone>();
  const closed: string[] = [];
  let onSnapshot: ((id: string) => void) | undefined;
  return {
    live, graves, closed,
    set onSnapshot(cb: ((id: string) => void) | undefined) {
      onSnapshot = cb;
    },
    isClosing: (id: string) => live.get(id)?.closing === true,
    info(id: string) {
      const t = live.get(id);
      return t && {
        terminalId: id, conversationId: t.conversationId, kind: t.kind, accountId: 'acc-1', pid: 1, lastActivityAt: t.lastActivityAt,
        ...(t.limit ? { limit: t.limit } : {}),
      };
    },
    tombstone: (id: string) => graves.get(id),
    async snapshot(id: string) {
      const t = live.get(id);
      const snap = t ? { snapshot: t.screen, offset: t.offset, cols: 80, rows: 24 } : graves.get(id)?.snapshot;
      await Promise.resolve();
      onSnapshot?.(id);
      return snap;
    },
    async close(id: string) {
      closed.push(id);
      live.delete(id);
      graves.delete(id);
    },
  };
}

function setup() {
  const terminals = fakeTerminals();
  const owners: TerminalOwners = new Map();
  let changes = 0;
  const clock = { now: 0 };
  const parking = createTerminalParking({ terminals, owners, changed: () => void changes++, now: () => clock.now });
  const main = scopeOf('1');
  const popped = scopeOf('7');
  const phone = scopeOf('remote:device-1');
  const hold = (scope: HandlerScope, id: string, conversationId: string, t: Partial<Live> = {}) => {
    terminals.live.set(id, { kind: 'shell', conversationId, lastActivityAt: 0, screen: `screen of ${id}`, offset: 10, ...t });
    owners.set(id, { scope, conversationId });
    scope.terminals.add(id);
  };
  const grave = (scope: HandlerScope, id: string, conversationId: string, exitCode: number | null, limit?: LimitBlock) => {
    graves(terminals).set(id, {
      terminalId: id, conversationId, kind: 'claude', exitCode, exitedAt: 1, ...(limit ? { limit } : {}),
      snapshot: { snapshot: `last screen of ${id}`, offset: 99, cols: 100, rows: 30 },
    });
    owners.set(id, { scope, conversationId });
    scope.terminals.add(id);
  };
  return { terminals, owners, parking, main, popped, phone, hold, grave, clock, changes: () => changes };
}
const graves = (t: ReturnType<typeof fakeTerminals>) => t.graves;

describe('parking', () => {
  it('a pop-out parks the session\'s terminals and tombstones a window held, and nothing else', () => {
    const x = setup();
    x.hold(x.main, 'term-a', 'conv-1');
    x.grave(x.main, 'term-b', 'conv-1', 3);
    x.hold(x.main, 'term-c', 'conv-2');                         // another session's
    x.hold(x.phone, 'term-p', 'conv-1');                        // the phone's own
    x.hold(x.main, 'term-d', 'conv-1', { closing: true });      // a tab the owner has just closed
    expect(x.parking.parkSession('conv-1')).toEqual(['term-a', 'term-b']);
    expect(x.parking.scope.owner).toBe(PARKED_OWNER);
    expect([...x.parking.scope.terminals]).toEqual(['term-a', 'term-b']);
    expect([...x.main.terminals]).toEqual(['term-c', 'term-d']);
    expect(x.owners.get('term-a')).toEqual({ scope: x.parking.scope, conversationId: 'conv-1', parkedFrom: x.main, parkedAt: 0 });
    expect(x.owners.get('term-p')!.scope).toBe(x.phone);
    expect(x.parking.isParked('term-a') && x.parking.isParked('term-b')).toBe(true);
    expect(x.parking.handover()).toEqual(['conv-1']);
    expect(x.changes()).toBeGreaterThan(0);
    expect(x.parking.parkSession('conv-1')).toEqual([]);         // already parked
  });

  it('a window whose page went parks everything it held but what was closing; a phone never parks', () => {
    const x = setup();
    x.hold(x.popped, 'term-a', 'conv-1');
    x.hold(x.popped, 'term-z', 'conv-1', { closing: true });
    expect(x.parking.parkScope(x.popped)).toEqual(['term-a']);
    expect([...x.popped.terminals]).toEqual(['term-z']);
    x.hold(x.phone, 'term-p', 'conv-1');
    expect(x.parking.parkScope(x.phone)).toEqual([]);
    expect(x.parking.park('term-p', 'conv-1')).toBe(false);
    expect(x.owners.get('term-p')!.scope).toBe(x.phone);
    expect(isRemoteScope(x.phone) && !isRemoteScope(x.main)).toBe(true);
  });

  it('a terminal opened for a window the session left is registered parked, remembering who asked', () => {
    const x = setup();
    x.terminals.live.set('term-new', { kind: 'claude', conversationId: 'conv-1', lastActivityAt: 0, screen: '', offset: 0 });
    expect(x.parking.park('term-new', 'conv-1', x.main)).toBe(true);
    expect(x.owners.get('term-new')).toEqual({ scope: x.parking.scope, conversationId: 'conv-1', parkedFrom: x.main, parkedAt: 0 });
    expect(x.parking.park('term-unknown', 'conv-1', x.main)).toBe(false);   // nothing by that id: nothing to wait for
  });

  it('take: all of the session\'s at once, to the caller; a second take gets nothing; each with its screen, exit and limit', async () => {
    const x = setup();
    x.hold(x.main, 'term-a', 'conv-1', { kind: 'claude', limit: LIMIT, screen: 'the TUI', offset: 42 });
    x.grave(x.main, 'term-b', 'conv-1', 1, LIMIT);
    x.hold(x.main, 'term-c', 'conv-2');
    x.parking.parkSession('conv-1');
    x.parking.parkSession('conv-2');
    const before = x.changes();
    const taking = x.parking.take(x.popped, 'conv-1');
    // Moved before the first await: a second adopt, or a window's release, sees them where they now are.
    expect([...x.popped.terminals]).toEqual(['term-a', 'term-b']);
    expect(await x.parking.take(scopeOf('9'), 'conv-1')).toEqual([]);
    expect(await taking).toEqual([
      { terminalId: 'term-a', kind: 'claude', cols: 80, rows: 24, snapshot: 'the TUI', offset: 42, limit: LIMIT },
      { terminalId: 'term-b', kind: 'claude', cols: 100, rows: 30, snapshot: 'last screen of term-b', offset: 99, exited: { exitCode: 1 }, limit: LIMIT },
    ]);
    expect(x.changes()).toBeGreaterThan(before);
    expect(x.owners.get('term-a')).toEqual({ scope: x.popped, conversationId: 'conv-1', repaint: true });   // its first resize repaints
    expect(x.owners.get('term-b')).toEqual({ scope: x.popped, conversationId: 'conv-1' });
    expect(x.parking.handover()).toEqual(['conv-2']);
    expect(await x.parking.take(x.phone, 'conv-2')).toEqual([]);   // never to a phone
    expect(await x.parking.take(x.parking.scope, 'conv-2')).toEqual([]);
  });

  it('take skips a terminal whose close started, and hands over the final screen of one that ended meanwhile', async () => {
    const x = setup();
    x.hold(x.main, 'term-a', 'conv-1', { screen: 'alive', offset: 5 });
    x.hold(x.main, 'term-b', 'conv-1');
    x.parking.parkSession('conv-1');
    x.terminals.live.get('term-b')!.closing = true;
    x.terminals.onSnapshot = (id) => {
      // term-a exits while its screen is being read: its tombstone has the rest of its output.
      x.terminals.live.delete(id);
      x.terminals.graves.set(id, {
        terminalId: id, conversationId: 'conv-1', kind: 'shell', exitCode: 0, exitedAt: 2,
        snapshot: { snapshot: 'alive, then gone', offset: 17, cols: 80, rows: 24 },
      });
    };
    expect(await x.parking.take(x.popped, 'conv-1')).toEqual([
      { terminalId: 'term-a', kind: 'shell', cols: 80, rows: 24, snapshot: 'alive, then gone', offset: 17, exited: { exitCode: 0 } },
    ]);
    expect(x.owners.get('term-b')!.scope).toBe(x.parking.scope);
  });

  it(`the sweep closes a parked shell idle for ${IDLE_TERMINAL_CLOSE_MS / 60_000} minutes, never a Claude TUI, never a busy or held one`, async () => {
    const x = setup();
    const now = 10 * IDLE_TERMINAL_CLOSE_MS;
    x.hold(x.main, 'term-idle', 'conv-1', { lastActivityAt: now - IDLE_TERMINAL_CLOSE_MS });
    x.hold(x.main, 'term-busy', 'conv-1', { lastActivityAt: now - IDLE_TERMINAL_CLOSE_MS + 1 });
    x.hold(x.main, 'term-tui', 'conv-1', { kind: 'claude', lastActivityAt: 0 });
    x.grave(x.main, 'term-dead', 'conv-1', 0);
    x.hold(x.main, 'term-held', 'conv-2', { lastActivityAt: 0 });   // a window holds it: the renderer's own sweep decides
    x.parking.parkSession('conv-1');
    expect(await x.parking.sweep(now)).toEqual(['term-idle']);
    expect(x.terminals.closed).toEqual(['term-idle']);
  });

  it('counts a parked shell idle from when it was parked, not from before: one that sat at a prompt in its window survives the move', async () => {
    const x = setup();
    const parkedAt = 10 * IDLE_TERMINAL_CLOSE_MS;
    // Twenty minutes at a prompt in the window that showed it (the renderer's sweep never touches the session on screen).
    x.hold(x.main, 'term-old', 'conv-1', { lastActivityAt: parkedAt - 20 * 60_000 });
    x.clock.now = parkedAt;
    x.parking.parkSession('conv-1');
    expect(x.owners.get('term-old')!.parkedAt).toBe(parkedAt);
    // A sweep tick a moment later, while the new window is still loading: it is still there to take over.
    expect(await x.parking.sweep(parkedAt + 60_000)).toEqual([]);
    expect(await x.parking.take(x.popped, 'conv-1')).toMatchObject([{ terminalId: 'term-old' }]);
    // Parked again (its window closed): the clock starts again then.
    x.clock.now = parkedAt + 2 * IDLE_TERMINAL_CLOSE_MS;
    x.parking.parkScope(x.popped);
    expect(await x.parking.sweep(x.clock.now + IDLE_TERMINAL_CLOSE_MS - 1)).toEqual([]);
    // Idle as long while parked: swept.
    expect(await x.parking.sweep(x.clock.now + IDLE_TERMINAL_CLOSE_MS)).toEqual(['term-old']);
  });
});
