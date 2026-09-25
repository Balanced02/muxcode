// A file or link dropped anywhere outside a drop zone must not navigate the window to it (Chromium's default for an unhandled drop).
// Main refuses such a navigation too (will-navigate), but cancelling it here means none starts. Drop zones (the sidebar, the home
// "Add a project" zone, the session's chat column) handle their events first and stay unaffected; text dragged into a text field is
// still inserted.
//
// It also tags every drag that STARTS inside the window with INTERNAL_DRAG_TYPE (lib/fileDrop.ts), so a drop zone can tell a
// transcript image being dragged around from a file dragged in from Finder or a web page: Chromium lists both as "Files".

import { INTERNAL_DRAG_TYPE } from './fileDrop';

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
