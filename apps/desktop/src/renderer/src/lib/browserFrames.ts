// The in-app browser's frames and cursor (ARCHITECTURE §5.19a). Deliberately NOT a store: frames arrive up to 60 times a second, and
// putting them through zustand would re-render the session on every one. The surface subscribes here and paints the canvas itself, so
// React sees only what changed for a human — the tabs, the URL, loading, follow (browserStore's `views`). The page's cursor comes the
// same way: it changes as the pointer moves, and the surface sets it straight on the canvas.

import type { BrowserCursor, BrowserFrame } from '@shared/browser';

type FrameListener = (frame: BrowserFrame) => void;

const listeners = new Map<string, Set<FrameListener>>();

/** Subscribes to one session's frames. Returns the unsubscribe, which the panel calls on unmount. */
export function onBrowserFrame(conversationId: string, listener: FrameListener): () => void {
  let set = listeners.get(conversationId);
  if (!set) {
    set = new Set();
    listeners.set(conversationId, set);
  }
  set.add(listener);
  return () => {
    const live = listeners.get(conversationId);
    if (!live) return;
    live.delete(listener);
    if (live.size === 0) listeners.delete(conversationId);
  };
}

/** Called by the event dispatcher (lib/bootstrap.ts). A frame nobody is watching is dropped here, not decoded. */
export function pushBrowserFrame(frame: BrowserFrame): void {
  const set = listeners.get(frame.conversationId);
  if (!set) return;
  for (const listener of set) listener(frame);
}

export interface BrowserCursorUpdate { conversationId: string; tabId: string; cursor: BrowserCursor }
type CursorListener = (update: BrowserCursorUpdate) => void;

const cursorListeners = new Map<string, Set<CursorListener>>();

/** Subscribes to one session's page cursor (`browser.cursor`: sent only when it changes under the owner's pointer). */
export function onBrowserCursor(conversationId: string, listener: CursorListener): () => void {
  let set = cursorListeners.get(conversationId);
  if (!set) {
    set = new Set();
    cursorListeners.set(conversationId, set);
  }
  set.add(listener);
  return () => {
    const live = cursorListeners.get(conversationId);
    if (!live) return;
    live.delete(listener);
    if (live.size === 0) cursorListeners.delete(conversationId);
  };
}

/** Called by the event dispatcher (lib/bootstrap.ts). */
export function pushBrowserCursor(update: BrowserCursorUpdate): void {
  const set = cursorListeners.get(update.conversationId);
  if (!set) return;
  for (const listener of set) listener(update);
}
