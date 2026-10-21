// What a drag carries, for the composer's drop zones (DESIGN §4 Composer "Drag-to-upload"; components/session/useFileDrop.ts).
// Pure predicates over the event's DataTransfer, so they are tested without a browser.
//
// Only a drag of FILES from outside the app is an upload. A text selection dragged around carries no "Files" type and is left alone;
// a drag that started inside the window (a transcript image, say) carries INTERNAL_DRAG_TYPE, which lib/dropGuard.ts adds to every
// dragstart, and is not an upload either even though Chromium lists an image drag as "Files" too.

/** Added to every drag that starts inside the window (dropGuard's dragstart listener). Custom types are only visible to the page. */
export const INTERNAL_DRAG_TYPE = 'application/x-muxcode-internal';

/**
 * A session dragged out of a window to open in a window of its own (DESIGN §6.20 tear-off, lib/tearOff.ts). The drag carries this type
 * (its value the conversation id) and the internal tag, never text/plain or text/uri-list: Finder, the Desktop and text apps refuse it,
 * so no clipping or .webloc is made, and every MuxCode window, whichever started it, accepts it (lib/dropGuard.ts).
 */
export const SESSION_DRAG_TYPE = 'application/x-muxcode-session';
/** A whole project dragged out of the main window by its sidebar group (DESIGN §6.21): as SESSION_DRAG_TYPE, its value the project id. */
export const PROJECT_DRAG_TYPE = 'application/x-muxcode-project';

/** The part of a DataTransfer these read: `types` always, `items` / `files` when the event exposes them. */
export interface DragData {
  types?: ArrayLike<string> | Iterable<string> | null;
  items?: ArrayLike<{ kind: string }> | null;
  files?: ArrayLike<File> | null;
}

function typesOf(dt: DragData | null | undefined): string[] {
  const types = dt?.types;
  if (!types) return [];
  try {
    return Array.from(types as ArrayLike<string>);
  } catch {
    return [];
  }
}

/** The drag carries files (a text selection does not). */
export function isFileDrag(dt: DragData | null | undefined): boolean {
  return typesOf(dt).includes('Files');
}

/** The drag started inside this window (dropGuard tags every dragstart). */
export function isInternalDrag(dt: DragData | null | undefined): boolean {
  return typesOf(dt).map((t) => t.toLowerCase()).includes(INTERNAL_DRAG_TYPE);
}

/** A session being torn off (SESSION_DRAG_TYPE). Readable during dragover (types only), so the drop zones and dropGuard can tell. */
export function isSessionDrag(dt: DragData | null | undefined): boolean {
  return typesOf(dt).map((t) => t.toLowerCase()).includes(SESSION_DRAG_TYPE);
}

/** A project being torn off (PROJECT_DRAG_TYPE), readable during dragover like a session's. */
export function isProjectDrag(dt: DragData | null | undefined): boolean {
  return typesOf(dt).map((t) => t.toLowerCase()).includes(PROJECT_DRAG_TYPE);
}

/** A session or a project being torn off: what dropGuard accepts everywhere and the tear-off's drop zone takes. */
export function isWindowDrag(dt: DragData | null | undefined): boolean {
  return isSessionDrag(dt) || isProjectDrag(dt);
}

/** Files dragged in from outside the app: the only drag the composer's drop zones take. */
export function isUploadDrag(dt: DragData | null | undefined): boolean {
  return isFileDrag(dt) && !isInternalDrag(dt);
}

/**
 * How many files the drag holds, when it says: Chromium exposes `items` (kind and type, not the data) during dragenter / dragover.
 * Undefined when it does not (or reports none), so the overlay falls back to "Drop files to attach".
 */
export function dragFileCount(dt: DragData | null | undefined): number | undefined {
  const items = dt?.items;
  let n = 0;
  if (items && typeof items.length === 'number') {
    for (let i = 0; i < items.length; i++) if (items[i]?.kind === 'file') n++;
  }
  if (n === 0 && dt?.files && typeof dt.files.length === 'number') n = dt.files.length;
  return n > 0 ? n : undefined;
}

/** The overlay's words: "Drop files to attach", or with the count when the drag reports it ("Drop 1 file to attach"). */
export function dropLabel(count: number | undefined): string {
  if (!count) return 'Drop files to attach';
  return `Drop ${count} ${count === 1 ? 'file' : 'files'} to attach`;
}

/** The files of a paste, but only when it has no text: a copied screenshot. A paste with text is left to the textarea. */
export function pastedFiles(dt: { getData(type: string): string; files?: ArrayLike<File> | null; items?: ArrayLike<{ kind: string; getAsFile(): File | null }> | null } | null): File[] {
  if (!dt) return [];
  let text = '';
  try {
    text = dt.getData('text/plain');
  } catch {
    text = '';
  }
  if (text) return [];
  const files = dt.files ? Array.from(dt.files) : [];
  if (files.length > 0) return files;
  const out: File[] = [];
  const items = dt.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item?.kind !== 'file') continue;
      const f = item.getAsFile();
      if (f) out.push(f);
    }
  }
  return out;
}
