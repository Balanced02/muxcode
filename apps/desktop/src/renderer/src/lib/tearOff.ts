// Tear-off: drag a session out of the main window to give it a window of its own (DESIGN §6.20, plan §3.1.1). The P0 spike that was to
// check how macOS reports a drag let go outside the window did not run, so both ways are built and neither depends on it:
//
//   - the drop zone (components/windows/TearOffDropZone.tsx) over the content area while a session drag is on: a drop there opens the
//     session's window under the pointer. It works when the main window fills the screen (maximised, full screen), with no "outside";
//   - a drag let go where nothing took it: `dragend` with dropEffect 'none'. Every MuxCode window takes a session drag wherever it is let
//     go (lib/dropGuard.ts), so 'none' means it was let go outside MuxCode, or cancelled (Esc). Main then opens the window only when the
//     pointer really is outside the window the drag started in (PopOutOptions.outside) — never judged against another window, which may
//     be on another desktop or minimised.
//
// The drag carries only SESSION_DRAG_TYPE (and the internal tag): nothing Finder, the Desktop or a text app takes. Its image is the ghost
// card (TearOffGhost, rendered off-screen for the drag): the session's mark, title and account in a small window. dragend is listened for
// on the element the drag started from, natively, so it is heard even if the row went from the list meanwhile (the sidebar also freezes
// its order for the drag). A session that cannot move (popOutBlocker: its handoff is submitting) is not dragged: the reason is said.

import { flushSync } from 'react-dom';
import { useAppStore } from '../state/appStore';
import { useUiStore } from '../state/uiStore';
import { SESSION_DRAG_TYPE } from './fileDrop';
import { popOutBlocker, popOutSession } from './sessionCarry';

/** Where the pointer holds the ghost card (240 × 150): the middle of its mini title bar. */
export const GHOST_HOLD = { x: 120, y: 14 } as const;
/** The ghost card's element (TearOffGhost). */
export const GHOST_SELECTOR = '[data-tearoff-ghost]';

/** A dragend point inside the page's viewport (CSS px): the drag was let go (or cancelled) over this window. */
export function pointInViewport(x: number, y: number, width = window.innerWidth, height = window.innerHeight): boolean {
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < width && y < height;
}

/** Bumped by every start and end: a drag that already ended never shows its zone late. */
let dragSeq = 0;

/**
 * dragstart on a session row or the title-bar button (`source`): the session goes on the drag, with the ghost card as its image. The
 * drop zone, the sidebar's hint and its frozen order follow a moment later (never in dragstart itself: changing the page under a drag
 * as it starts can end it in Chromium).
 */
export function startSessionDrag(e: DragEvent, conversationId: string, source: HTMLElement): void {
  const dt = e.dataTransfer;
  if (!dt) return;
  const blocked = popOutBlocker(conversationId);
  if (blocked) {
    e.preventDefault();   // no drag
    useAppStore.getState().pushNotice({ level: 'info', message: blocked });
    return;
  }
  // Only the session: nothing a text app, Finder or the Desktop would take (the internal tag, set by dropGuard, stays).
  for (const type of ['text/plain', 'text/uri-list', 'text/html']) {
    try {
      dt.clearData(type);
    } catch {
      /* read-only in a synthetic event */
    }
  }
  dt.setData(SESSION_DRAG_TYPE, conversationId);
  dt.effectAllowed = 'move';
  flushSync(() => useUiStore.getState().setSessionDragGhost(conversationId));
  const ghost = document.querySelector<HTMLElement>(GHOST_SELECTOR);
  if (ghost) dt.setDragImage(ghost, GHOST_HOLD.x, GHOST_HOLD.y);

  const seq = ++dragSeq;
  source.addEventListener('dragend', (end) => endSessionDrag(end as DragEvent, conversationId), { once: true });
  setTimeout(() => {
    if (dragSeq === seq) useUiStore.getState().setSessionDrag({ conversationId });
  }, 0);
}

/**
 * dragend: the zone, the hint and the ghost go. Let go where nothing took it (dropEffect 'none'), the session opens in a window of its
 * own under the pointer — if main finds the pointer outside this window. Taken anywhere in MuxCode (the zone opened it already; anywhere
 * else, nothing), it does nothing.
 */
export function endSessionDrag(e: DragEvent, conversationId: string): void {
  dragSeq++;
  const ui = useUiStore.getState();
  ui.setSessionDrag(null);
  ui.setSessionDragGhost(null);
  if (e.dataTransfer?.dropEffect !== 'none') return;
  void popOutSession(conversationId, { at: 'cursor', outside: true, pointerLeft: !pointInViewport(e.clientX, e.clientY) });
}

/** Tests: forget a drag in progress. */
export function resetTearOffForTests(): void {
  dragSeq++;
  useUiStore.setState({ sessionDrag: null, sessionDragGhost: null });
}
