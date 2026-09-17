// A file or link dropped anywhere outside a drop zone must not navigate the window to it (Chromium's default for an unhandled drop).
// Main refuses such a navigation too (will-navigate), but cancelling it here means none starts. Drop zones (the sidebar, the home
// "Add a project" zone) handle their events first and stay unaffected; text dragged into a text field is still inserted.

const EDITABLE = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return typeof el?.closest === 'function' && !!el.closest(EDITABLE);
}

function carriesFiles(e: Event): boolean {
  const types = (e as DragEvent).dataTransfer?.types;
  return !!types && Array.from(types).includes('Files');
}

/** Cancels the default of every `dragover` / `drop` that reaches `target` (default: document). Returns an uninstall function. */
export function installDropGuard(target: Pick<Document, 'addEventListener' | 'removeEventListener'> = document): () => void {
  const cancel = (e: Event) => {
    if (isEditableTarget(e.target) && !carriesFiles(e)) return;   // text into a text field: the default inserts it
    e.preventDefault();
  };
  target.addEventListener('dragover', cancel);
  target.addEventListener('drop', cancel);
  return () => {
    target.removeEventListener('dragover', cancel);
    target.removeEventListener('drop', cancel);
  };
}
