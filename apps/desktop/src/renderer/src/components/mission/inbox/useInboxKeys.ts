// The inbox's keydown listener (DESIGN §6.8 Inbox, §7): one window listener in the capture phase (as AgentTranscriptDrawer's), so it sees
// a key before a focused row or button does and can claim it (preventDefault) — which is also what stops R3's Esc-back, running later
// in the bubble phase, when the inbox turned esc into "back to the queue". The handler always sees the latest render's closure.

import { useEffect, useRef } from 'react';

export function useInboxKeys(onKey: (e: KeyboardEvent) => void, enabled = true): void {
  const ref = useRef(onKey);
  ref.current = onKey;
  useEffect(() => {
    if (!enabled) return;
    const listener = (e: KeyboardEvent) => ref.current(e);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, [enabled]);
}
