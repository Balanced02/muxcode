// Which session the tablet's Sessions split has open (DESIGN §6.17 "On a tablet").
//
// On a phone a session is a route pushed over the list, and the route is the selection. On a tablet the session sits *beside* the
// list, so the selection has to outlive the things that unmount around it: switching to the Inbox and back, opening a session's
// Agents wall over the split, or the window narrowing to a phone's width and widening again. So it is module state, like the
// connection and the data store (src/session/live.tsx), rather than a route param that a tab switch would drop.
//
// Pure: zustand's vanilla store and no React, so a test can drive it. `useSelectedSession` (hooks.ts) is the React half.

import { createStore } from 'zustand/vanilla';

export interface SplitSelection {
  /** The open session's conversation id, or undefined for the empty detail pane. */
  selected: string | undefined;
}

export const splitSelection = createStore<SplitSelection>(() => ({ selected: undefined }));

/** Open a session in the split, or close it with `undefined` (after an archive, say). */
export function selectSession(conversationId: string | undefined): void {
  if (splitSelection.getState().selected === conversationId) return;
  splitSelection.setState({ selected: conversationId });
}
