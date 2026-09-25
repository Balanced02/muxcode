// One drop zone for files (DESIGN §4 Composer "Drag-to-upload"): the session's whole chat column (ChatSurface) and, where there is
// no such column (Mission Control's reply box), the composer card itself. Both use this hook, and the composer uses its own only when
// no ChatSurface is around it, so there are never two zones competing for the same drop.
//
// Which drags count is lib/fileDrop.ts: files from outside the app only. A text selection passes through untouched, and so does a drag
// that started in the window (a transcript image). A disabled zone (a composer that can't send) shows nothing and takes nothing; the
// window-wide dropGuard then cancels the drop so it never navigates. Only the zone's own DOM counts: a dialog or popover portalled out
// of it is not part of it, although React bubbles the portal's events up to the zone (inZone).
//
// The overlay must never stick. Nothing counts dragenter / dragleave pairs (one missed event and a counter is wrong for good); instead:
//   - dragenter / dragover inside the zone keep it shown;
//   - dragleave hides it LEAVE_MS later, unless a dragenter / dragover inside the zone comes first (moving between children);
//   - a drop or dragend anywhere in the window, Escape, or the window losing focus hide it at once;
//   - and it hides by itself WATCHDOG_MS after the last dragover (Chromium repeats dragover every few hundred ms while a drag hovers,
//     even over a still pointer), in case a cancelled drag sent nothing at all.

import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { dragFileCount, isFileDrag, isUploadDrag } from '../../lib/fileDrop';

export const LEAVE_MS = 60;
export const WATCHDOG_MS = 1_500;

/**
 * The event happened on the zone's own DOM. React bubbles a synthetic event through a portal to its React ancestors, so without this a
 * file dropped on a dialog or popover opened from inside the zone (the transcript's image viewer, the model picker) would attach to
 * the composer behind it. Such a layer is not part of the zone: its drop is nobody's, and dropGuard cancels it.
 */
function inZone(e: DragEvent<HTMLElement>): boolean {
  const target = e.target;
  return target instanceof Node && e.currentTarget.contains(target);
}

export interface FileDropOptions {
  /** Off: no overlay, and a drop is not taken (the window's dropGuard cancels it). */
  enabled: boolean;
  /** The files of a drop on the zone (never called with none). */
  onFiles(files: File[]): void;
}

export interface FileDropState {
  /** A file drag is over the zone: show the overlay. */
  active: boolean;
  /** How many files the drag reports, when it does. */
  count?: number;
  /** Spread onto the zone's element. */
  handlers: {
    onDragEnter(e: DragEvent<HTMLElement>): void;
    onDragOver(e: DragEvent<HTMLElement>): void;
    onDragLeave(e: DragEvent<HTMLElement>): void;
    onDrop(e: DragEvent<HTMLElement>): void;
  };
}

export function useFileDrop({ enabled, onFiles }: FileDropOptions): FileDropState {
  const [state, setState] = useState<{ active: boolean; count?: number }>({ active: false });
  const activeRef = useRef(false);
  const countRef = useRef<number | undefined>(undefined);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const watchdog = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const stopTimers = () => {
    if (leaveTimer.current !== undefined) clearTimeout(leaveTimer.current);
    if (watchdog.current !== undefined) clearTimeout(watchdog.current);
    leaveTimer.current = undefined;
    watchdog.current = undefined;
  };

  const hide = useCallback(() => {
    stopTimers();
    if (!activeRef.current) return;
    activeRef.current = false;
    countRef.current = undefined;
    setState({ active: false });
  }, []);

  const show = (count: number | undefined) => {
    if (leaveTimer.current !== undefined) clearTimeout(leaveTimer.current);
    leaveTimer.current = undefined;
    if (watchdog.current !== undefined) clearTimeout(watchdog.current);
    watchdog.current = setTimeout(hide, WATCHDOG_MS);
    if (activeRef.current && countRef.current === count) return;
    activeRef.current = true;
    countRef.current = count;
    setState({ active: true, count });
  };

  // Disabled mid-drag (the account hit its limit, a switch started): the overlay goes at once.
  useEffect(() => {
    if (!enabled) hide();
  }, [enabled, hide]);

  // While shown: a drop or dragend anywhere (capture: before any zone's own handler), Escape, or the window losing focus end it.
  useEffect(() => {
    if (!state.active || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    window.addEventListener('drop', hide, true);
    window.addEventListener('dragend', hide, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', hide);
    return () => {
      window.removeEventListener('drop', hide, true);
      window.removeEventListener('dragend', hide, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', hide);
    };
  }, [state.active, hide]);

  useEffect(() => () => stopTimers(), []);

  const onDragEnter = (e: DragEvent<HTMLElement>) => {
    if (!enabledRef.current || !inZone(e) || !isUploadDrag(e.dataTransfer)) return;
    e.preventDefault();
    show(dragFileCount(e.dataTransfer));
  };
  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (!enabledRef.current || !inZone(e) || !isUploadDrag(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    show(dragFileCount(e.dataTransfer) ?? countRef.current);
  };
  const onDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!activeRef.current || !inZone(e)) return;
    // Into one of the zone's own children: still inside. (Chromium may leave relatedTarget null; the timer covers that case.)
    const next = e.relatedTarget;
    if (next instanceof Node && e.currentTarget.contains(next)) return;
    if (leaveTimer.current !== undefined) clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(hide, LEAVE_MS);
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    if (!isFileDrag(e.dataTransfer)) return;   // a text selection: its default (insert into a text field) stands
    hide();
    if (!enabledRef.current || !inZone(e) || !isUploadDrag(e.dataTransfer)) return;   // not taken: dropGuard cancels it
    e.preventDefault();
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) onFilesRef.current(files);
  };

  return { active: state.active, count: state.count, handlers: { onDragEnter, onDragOver, onDragLeave, onDrop } };
}
