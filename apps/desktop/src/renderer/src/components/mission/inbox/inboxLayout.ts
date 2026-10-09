// What Mission Control's inbox has and the phone's deck does not (DESIGN §6.8 Inbox): the two-pane layout and the keyboard's pacing.
// Everything else the inbox decides — the sections, the kinds, the order, the waits, the row text, where a decision moves to — is
// `@shared/inbox/model`, the one model both clients run (docs/REMOTE.md §7).

/** Below this body width the inbox collapses to one pane (the main column floor is 520 px, DESIGN R2). */
export const TWO_PANE_MIN = 820;
/** A card must be on screen this long before a key can decide it (no one answers a card they have not seen). */
export const DECISION_ARM_MS = 350;
/** The selected session is opened (conversations.open) once the selection has settled this long. */
export const OPEN_DEBOUNCE_MS = 120;
/** How long the key echo stays up. */
export const KEY_ECHO_MS = 2400;

/**
 * Mission Control's side of the model's one client switch (`InboxInput.timeLimitCards`): off. A background command's time limit is a
 * card in the phone's Inbox deck; on the Mac it stays on the Agents List row and the notice above the composer (ARCHITECTURE §9.72), the
 * two places the owner picked. Every Mac caller of `buildInbox` / `classify` passes it — the Inbox, the "N need you" pill, a popped
 * session's placeholder — so they classify alike.
 */
export const MISSION_TIME_LIMIT_CARDS = false;

/** Two panes when there is room (jsdom measures 0: two panes). */
export function inboxLayout(width: number): 'two' | 'one' {
  return width === 0 || width >= TWO_PANE_MIN ? 'two' : 'one';
}
