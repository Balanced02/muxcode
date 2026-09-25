// Esc closes an expanded Agents monitor (the Graph's panel, the Office close-up) and nothing else: it is caught on the window in
// the capture phase — the AgentTranscriptDrawer pattern — so it never reaches the session's own Esc handling (interrupt, Back).
//
// It stands aside when something above the monitor owns Esc: an open dialog (a Stop confirmation, the transcript drawer), an alert
// dialog, a menu or an open select handles its own, and an Esc that is part of an IME composition, a key repeat, or already handled
// is not ours.

import { useEffect, useRef } from 'react';
import { inBrowserSurface } from '../../../lib/shortcuts';

/**
 * Layers that take Esc before the monitor does. This listener runs on the window in the capture phase, BEFORE Radix's own Esc
 * listener (document, capture), so it must stand aside for every open Radix layer by hand: a dialog, an alert dialog, a menu, and
 * an open Select's listbox (the header's "Show agents of" picker) — without that, Esc closed the monitor and left the picker open.
 * The Graph rail's always-present listbox has no data-state and does not count.
 */
const OWNS_ESCAPE = '[role=dialog][data-state=open], [role=alertdialog], [role=menu], [role=listbox][data-state=open]';

export function useEscapeToClose(active: boolean, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.repeat) return;
      // Esc typed into an in-app browser (§5.19a) is the page's, or its address bar's.
      if (inBrowserSurface(e.target)) return;
      if (document.querySelector(OWNS_ESCAPE)) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active]);
}
