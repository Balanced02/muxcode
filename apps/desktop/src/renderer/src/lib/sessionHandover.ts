// A session moving between windows, as this page sees it (ARCHITECTURE §5.10 session and project windows, §6.2): main keeps the truth —
// which sessions and projects are out (`popped`, `projects`) and which sessions have something waiting for a window to take it over
// (`handover`: parked terminals, exited tabs' tombstones, a carry) — and every page reacts to it the same way, whatever moved the session
// and whether this page was even there when it moved (a reloaded, re-created or crashed-and-reloaded main window included). So adoption
// is pulled, not pushed:
//
//   - a session this window no longer holds: its terminals are forgotten here (never closed: main has parked them for its new window);
//   - a handover this window holds: taken over — its carry (windows.takeCarry, lib/sessionCarry applyCarry) and its terminals
//     (terminal.adopt, laid out as the carry says) — at boot and on every windows.changed. Taking over is idempotent, so the page that
//     races its own boot, or TerminalView adopting before its automatic shell, never takes anything twice.
//
// A session window takes its own carry once, at boot (after that the carry main holds for it is its own stash), then keeps its carry
// stashed in main as it changes (startCarryStash). A project window takes over every session main lists for it at boot (its carries
// included: main releases what its previous page stashed, so a reload finds them listed too) before it shows anything, then keeps the
// carries of its sessions stashed (lib/projectWindows startProjectCarryStash). Nothing is taken over before the session list has loaded,
// so a carry always finds its session's folder (the commit message and the open files are the folder's) and its project.
//
// Started once by bootstrap (startApp).

import { api } from './api';
import { applyCarry, startCarryStash } from './sessionCarry';
import { useProjectsStore } from '../state/projectsStore';
import { useTerminalStore } from '../state/terminalStore';
import { hostsHere, projectOfConversation, useWindowsStore, type WindowsState } from '../state/windowsStore';
import { startProjectCarryStash } from './projectWindows';
import { projectWindowId, sessionWindowId } from './windowMode';

/** Sessions being taken over now (one at a time per session). */
const inFlight = new Map<string, Promise<void>>();

/**
 * Takes over what waits for `conversationId` in this window: its carry (unless `carry` is false: a session window takes its own only at
 * boot), then its parked terminals and exited tabs, in the carry's layout.
 */
export function takeOver(conversationId: string, o: { carry?: boolean } = {}): Promise<void> {
  const running = inFlight.get(conversationId);
  if (running) return running;
  const run = (async () => {
    let carry = null;
    if (o.carry !== false) {
      try {
        carry = await api.windows.takeCarry(conversationId);
      } catch {
        carry = null;   // another window holds it, or an older main
      }
    }
    if (carry) applyCarry(conversationId, carry);
    await useTerminalStore.getState().adopt(conversationId, carry?.terminal);
  })().catch((err: unknown) => console.warn('[windows] taking over a session failed', err));
  inFlight.set(conversationId, run);
  void run.finally(() => {
    if (inFlight.get(conversationId) === run) inFlight.delete(conversationId);
  });
  return run;
}

/**
 * One pass over main's lists: forget what left, take over what waits here (a session window's own carry only at boot). Resolves once
 * everything it started taking over is in.
 */
export function followWindows(s: Pick<WindowsState, 'popped' | 'projects' | 'handover'>): Promise<void> {
  const terminals = useTerminalStore.getState();
  const held = new Set([...Object.keys(terminals.groups), ...Object.values(terminals.sessions).map((x) => x.conversationId)]);
  for (const id of held) if (!hostsHere(id, s)) terminals.forget(id);
  const own = sessionWindowId();
  // A project window takes over only the sessions it knows to be its project's (hostsHere counts an unknown one as its own, for routes).
  const known = (id: string) => projectWindowId() === undefined || projectOfConversation(id) !== undefined;
  const taking: Promise<void>[] = [];
  for (const id of s.handover) if (hostsHere(id, s) && known(id)) taking.push(takeOver(id, { carry: id !== own }));
  return Promise.all(taking).then(() => undefined);
}

/**
 * Follows windowsStore from now on. A session window also takes its own session over once, at boot, whether or not main lists it (its
 * page may be a reload of the window that held it). Returns a stop function.
 */
export function startSessionHandover(): () => void {
  let booted = false;
  let stopStash: (() => void) | undefined;
  let stopped = false;
  const listed = () => {
    const status = useProjectsStore.getState().status.summaries;
    return status === 'ready' || status === 'error';
  };
  const onChange = () => {
    const s = useWindowsStore.getState();
    if (s.status !== 'ready' || !listed()) return;
    const own = sessionWindowId();
    const project = projectWindowId();
    if (!booted) {
      booted = true;
      if (own !== undefined) {
        void takeOver(own, { carry: true }).then(() => {
          if (stopped) return;
          useWindowsStore.setState({ tookOver: true });
          stopStash = startCarryStash(own);
        });
      } else if (project !== undefined) {
        // Everything main lists for this window is in before its sessions' views mount; then it keeps their carries stashed.
        void followWindows(s).then(() => {
          if (stopped) return;
          useWindowsStore.setState({ tookOver: true });
          stopStash = startProjectCarryStash(project);
        });
        return;
      } else {
        useWindowsStore.setState({ tookOver: true });
      }
    }
    void followWindows(s);
  };
  const offWindows = useWindowsStore.subscribe((s, prev) => {
    if (s.popped !== prev.popped || s.projects !== prev.projects || s.handover !== prev.handover || s.status !== prev.status) onChange();
  });
  const offProjects = useProjectsStore.subscribe((s, prev) => {
    if (s.status.summaries !== prev.status.summaries) onChange();
  });
  onChange();
  return () => {
    stopped = true;
    offWindows();
    offProjects();
    stopStash?.();
  };
}

/** Tests: forget the adoptions in flight. */
export function resetSessionHandoverForTests(): void {
  inFlight.clear();
}
