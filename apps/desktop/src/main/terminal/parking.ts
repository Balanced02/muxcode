// Terminals no window holds (docs/ARCHITECTURE.md §5.10 "Per window", session windows). A session can leave the main window for a
// window of its own and come back, and its terminals — the shells, the Claude TUI, and the exited tabs its tombstones keep — must go
// with it without their processes noticing. So a terminal is never moved straight from one window to another: it is parked, in a
// pseudo-scope that belongs to no window, and taken from there by whichever window next shows its session (terminal.adopt).
//
//   - Parked at a pop-out (parkSession: the session's terminals the main window held), when a session window's page goes (parkScope:
//     a close, a crash, a reload), or when a terminal.open resolves for a window the session has left (park). Parking is synchronous:
//     `releaseOwner` parks before its first await, so an adopt that follows always finds them.
//   - Taken (take) by the session's host only (the handlers check it), all at once and synchronously, so a second adopt finds nothing;
//     then each one's snapshot is read: its serialised screen, or its tombstone's.
//   - Never parked or taken: a terminal whose close has started (a tab the owner has just closed never comes back), and a phone's own.
//   - Nothing about the process changes: the pty, the terminal id, the Claude slot and the session's lock (LiveLock) stay as they are,
//     so the one-live-writer rule holds while a terminal is parked, however long.
//   - While parked, a shell nobody types into and that prints nothing for IDLE_TERMINAL_CLOSE_MS is closed (sweep); a Claude TUI never
//     is: it keeps its session until a window takes it over, at worst the main window's next page. The time counts from its last input
//     or output or from when it was parked (`parkedAt`), whichever is later: a shell that sat idle at a prompt in the window showing it
//     was never the renderer's to sweep, and moving it must not make it one a sweep tick kills before its new window takes it.

import type { AdoptedTerminal } from '@shared/sessionWindows';
import { IDLE_TERMINAL_CLOSE_MS } from '@shared/sessionWindows';
import type { HandlerScope, TerminalOwners } from '../ipc/handlers';
import type { TerminalManager } from './TerminalManager';

/** The owner key of the parked pseudo-scope: no window has it (webContents ids are numbers) and no phone (`remote:<deviceId>`). */
export const PARKED_OWNER = 'parked';
/** How often the parked shells are swept. */
export const PARKED_SWEEP_MS = 60_000;

/** A phone's scope: its terminals are its own and never parked, moved or taken over by a window (docs/REMOTE.md §1.4). */
export const isRemoteScope = (scope: HandlerScope): boolean => scope.owner.startsWith('remote:');

export interface TerminalParking {
  /** The parked pseudo-scope (in no scope map, with no handlers). */
  readonly scope: HandlerScope;
  isParked(terminalId: string): boolean;
  /**
   * Parks one terminal: one a window holds (moved here, remembering that window as `parkedFrom`), or one that has just been opened for
   * a window the session left (registered here). False, and nothing moved, for a terminal whose close has started or a phone's.
   */
  park(terminalId: string, conversationId: string, from?: HandlerScope): boolean;
  /** Parks every terminal and tombstone of the session that a window holds (a pop-out). Returns their ids. */
  parkSession(conversationId: string): string[];
  /** Parks everything a window held (its page went). Returns their ids; the ones whose close had started stay in `scope` and finish. */
  parkScope(scope: HandlerScope): string[];
  /** Hands the session's parked terminals to `scope` (terminal.adopt; the caller checked the host), with their screens. */
  take(scope: HandlerScope, conversationId: string): Promise<AdoptedTerminal[]>;
  /** The sessions with terminals or tombstones parked, in the order they were parked. */
  handover(): string[];
  /** Closes the parked shells idle for `idleMs` at `now`, counted from max(last activity, parked at) (never a Claude TUI). Returns their ids. */
  sweep(now: number): Promise<string[]>;
}

export interface TerminalParkingOptions {
  terminals: Pick<TerminalManager, 'isClosing' | 'info' | 'tombstone' | 'snapshot' | 'close'>;
  owners: TerminalOwners;
  /** The parked sessions changed (index.ts and the renderers learn it from windows.changed). */
  changed(): void;
  /** Default IDLE_TERMINAL_CLOSE_MS. */
  idleMs?: number;
  /** The clock `parkedAt` is read from (epoch ms; default Date.now). */
  now?(): number;
}

export function createTerminalParking(o: TerminalParkingOptions): TerminalParking {
  const idleMs = o.idleMs ?? IDLE_TERMINAL_CLOSE_MS;
  const now = o.now ?? (() => Date.now());
  const scope: HandlerScope = {
    owner: PARKED_OWNER, released: false, watches: new Map(), agentWatches: new Map(), browserWatches: new Set(), browserSurfaces: new Map(),
    terminals: new Set(), handlers: undefined,
  };
  const known = (terminalId: string) => o.terminals.info(terminalId) !== undefined || o.terminals.tombstone(terminalId) !== undefined;

  const park: TerminalParking['park'] = (terminalId, conversationId, from) => {
    if (o.terminals.isClosing(terminalId) || !known(terminalId)) return false;
    const entry = o.owners.get(terminalId);
    if (entry?.scope === scope) return true;
    const holder = entry?.scope ?? from;
    if (holder && isRemoteScope(holder)) return false;
    entry?.scope.terminals.delete(terminalId);
    o.owners.set(terminalId, { scope, conversationId: entry?.conversationId ?? conversationId, ...(holder ? { parkedFrom: holder } : {}), parkedAt: now() });
    scope.terminals.add(terminalId);
    o.changed();
    return true;
  };

  return {
    scope,
    isParked: (terminalId) => o.owners.get(terminalId)?.scope === scope,
    park,
    parkSession(conversationId) {
      const ids: string[] = [];
      for (const [terminalId, entry] of [...o.owners]) {
        if (entry.conversationId !== conversationId || entry.scope === scope || isRemoteScope(entry.scope)) continue;
        if (park(terminalId, conversationId)) ids.push(terminalId);
      }
      return ids;
    },
    parkScope(from) {
      if (isRemoteScope(from)) return [];
      const ids: string[] = [];
      for (const terminalId of [...from.terminals]) {
        const entry = o.owners.get(terminalId);
        if (entry && park(terminalId, entry.conversationId)) ids.push(terminalId);
      }
      return ids;
    },
    async take(to, conversationId) {
      if (to === scope || isRemoteScope(to)) return [];
      const ids = [...scope.terminals].filter((id) => o.owners.get(id)?.conversationId === conversationId && !o.terminals.isClosing(id));
      if (ids.length === 0) return [];
      for (const terminalId of ids) {
        scope.terminals.delete(terminalId);
        // The window that takes a live terminal over sends its size first: that resize nudges the program to repaint (§5.9).
        o.owners.set(terminalId, { scope: to, conversationId, ...(o.terminals.info(terminalId) ? { repaint: true } : {}) });
        to.terminals.add(terminalId);
      }
      o.changed();
      const adopted = await Promise.all(ids.map(async (terminalId): Promise<AdoptedTerminal | undefined> => {
        const kind = o.terminals.info(terminalId)?.kind ?? o.terminals.tombstone(terminalId)?.kind;
        let snap = await o.terminals.snapshot(terminalId);
        const live = o.terminals.info(terminalId);
        const grave = live ? undefined : o.terminals.tombstone(terminalId);
        if (grave) snap = grave.snapshot;       // it ended meanwhile: its last screen, up to its last output
        if (!snap || !kind) return undefined;   // gone meanwhile (its tombstone aged out)
        const limit = live?.limit ?? grave?.limit;
        return {
          terminalId, kind, cols: snap.cols, rows: snap.rows, snapshot: snap.snapshot, offset: snap.offset,
          ...(grave ? { exited: { exitCode: grave.exitCode } } : {}),
          ...(limit ? { limit } : {}),
        };
      }));
      return adopted.filter((a): a is AdoptedTerminal => a !== undefined);
    },
    handover() {
      const sessions: string[] = [];
      for (const terminalId of scope.terminals) {
        const conversationId = o.owners.get(terminalId)?.conversationId;
        if (conversationId && !sessions.includes(conversationId)) sessions.push(conversationId);
      }
      return sessions;
    },
    async sweep(at) {
      const idle = [...scope.terminals].filter((terminalId) => {
        const info = o.terminals.info(terminalId);
        if (info?.kind !== 'shell' || o.terminals.isClosing(terminalId)) return false;
        const since = Math.max(info.lastActivityAt, o.owners.get(terminalId)?.parkedAt ?? 0);
        return at - since >= idleMs;
      });
      await Promise.allSettled(idle.map((terminalId) => o.terminals.close(terminalId)));
      return idle;
    },
  };
}
