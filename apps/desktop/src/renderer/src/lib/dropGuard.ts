// A file or link dropped anywhere outside a drop zone must not navigate the window to it (Chromium's default for an unhandled drop).
// Main refuses such a navigation too (will-navigate), but cancelling it here means none starts. Drop zones (the sidebar, the home
// "Add a project" zone, the session's chat column) handle their events first and stay unaffected; text dragged into a text field is
// still inserted.
//
// It also tags every drag that STARTS inside the window with INTERNAL_DRAG_TYPE (lib/fileDrop.ts), so a drop zone can tell a
// transcript image being dragged around from a file dragged in from Finder or a web page: Chromium lists both as "Files".
//
// A session or project being torn off (SESSION_DRAG_TYPE, PROJECT_DRAG_TYPE, DESIGN §6.20, §6.21) is accepted everywhere in every MuxCode
// window, a text field included: a
// drag let go where nothing accepted it ends with dropEffect 'none', which is how the tear-off tells "let go outside the window" (the
// session opens in a window of its own there). A text field that refused it would read as outside. Letting go over the window itself —
// its sidebar, a field, another MuxCode window — does nothing (only the drop zone over the content area opens a window).

import { INTERNAL_DRAG_TYPE, isWindowDrag } from './fileDrop';

const EDITABLE = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return typeof el?.closest === 'function' && !!el.closest(EDITABLE);
}

function carriesFiles(e: Event): boolean {
  const types = (e as DragEvent).dataTransfer?.types;
  return !!types && Array.from(types).includes('Files');
}

/** Marks a drag that started in this window (capture phase, before any element's own dragstart handler). Never throws. */
export function tagInternalDrag(e: Event): void {
  const dt = (e as DragEvent).dataTransfer;
  try {
    dt?.setData(INTERNAL_DRAG_TYPE, '1');
  } catch {
    // a read-only DataTransfer (not a real dragstart): nothing to tag
  }
}

/**
 * Cancels the default of every `dragover` / `drop` that reaches `target` (default: document), and tags every `dragstart` as internal.
 * Returns an uninstall function.
 */
export function installDropGuard(target: Pick<Document, 'addEventListener' | 'removeEventListener'> = document): () => void {
  const cancel = (e: Event) => {
    const dt = (e as DragEvent).dataTransfer;
    if (isWindowDrag(dt)) {
      // Taken, wherever it is let go inside MuxCode: never "outside" (above). It moves nothing: the drop does nothing here.
      e.preventDefault();
      if (dt && e.type === 'dragover') dt.dropEffect = 'move';
      return;
    }
    if (isEditableTarget(e.target) && !carriesFiles(e)) return;   // text into a text field: the default inserts it
    e.preventDefault();
  };
  target.addEventListener('dragstart', tagInternalDrag, true);
  target.addEventListener('dragover', cancel);
  target.addEventListener('drop', cancel);
  return () => {
    target.removeEventListener('dragstart', tagInternalDrag, true);
    target.removeEventListener('dragover', cancel);
    target.removeEventListener('drop', cancel);
  };
}
