// Mirrored browser frames (ARCHITECTURE §5.19a). Deliberately NOT a store: frames arrive up to 15 times a second, and putting them
// through zustand would re-render the session on every one. The panel subscribes here and paints the canvas itself, so React sees
// only what changed for a human — the URL, the tab count, whether it is streaming (browserStore's `views`).

import type { BrowserFrame } from '@shared/browser';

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
