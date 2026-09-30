// A session moving between windows, as this page sees it (ARCHITECTURE §5.10 session windows, §6.2): main keeps the truth — which
// sessions are out (`popped`) and which have something waiting for a window to take it over (`handover`: parked terminals, exited tabs'
// tombstones, a carry) — and every page reacts to it the same way, whatever moved the session and whether this page was even there when
// it moved (a reloaded, re-created or crashed-and-reloaded main window included). So adoption is pulled, not pushed:
//
//   - a session this window no longer holds: its terminals are forgotten here (never closed: main has parked them for its new window);
//   - a handover this window holds: taken over (terminal.adopt), at boot and on every windows.changed. Taking over is idempotent, so the
//     page that races its own boot, or TerminalView adopting before its automatic shell, never takes anything twice.
//
// Started once by bootstrap (startApp).

import { useTerminalStore } from '../state/terminalStore';
import { hostsHere, useWindowsStore, type WindowsState } from '../state/windowsStore';
import { sessionWindowId } from './windowMode';

/** Sessions being taken over now (one at a time per session). */
const inFlight = new Map<string, Promise<void>>();

/** Takes over what waits for `conversationId` in this window: its parked terminals and exited tabs. */
export function takeOver(conversationId: string): Promise<void> {
  const running = inFlight.get(conversationId);
  if (running) return running;
  const run = (async () => {
    await useTerminalStore.getState().adopt(conversationId);
  })().catch((err: unknown) => console.warn('[windows] taking over a session failed', err));
  inFlight.set(conversationId, run);
  void run.finally(() => {
    if (inFlight.get(conversationId) === run) inFlight.delete(conversationId);
  });
  return run;
}

/** One pass over main's lists: forget what left, take over what waits here. */
export function followWindows(s: Pick<WindowsState, 'popped' | 'handover'>): void {
  const terminals = useTerminalStore.getState();
  const held = new Set([...Object.keys(terminals.groups), ...Object.values(terminals.sessions).map((x) => x.conversationId)]);
  for (const id of held) if (!hostsHere(id, s.popped)) terminals.forget(id);
  for (const id of s.handover) if (hostsHere(id, s.popped)) void takeOver(id);
}

/**
 * Follows windowsStore from now on. A session window also takes its own session over once, at boot, whether or not main lists it (its
 * page may be a reload of the window that held it). Returns a stop function.
 */
export function startSessionHandover(): () => void {
  let booted = false;
  const onChange = (s: WindowsState) => {
    if (s.status !== 'ready') return;
    followWindows(s);
    if (!booted) {
      booted = true;
      const own = sessionWindowId();
      if (own !== undefined) void takeOver(own);
    }
  };
  const off = useWindowsStore.subscribe((s, prev) => {
    if (s.popped !== prev.popped || s.handover !== prev.handover || s.status !== prev.status) onChange(s);
  });
  onChange(useWindowsStore.getState());
  return off;
}

/** Tests: forget the adoptions in flight. */
export function resetSessionHandoverForTests(): void {
  inFlight.clear();
}
