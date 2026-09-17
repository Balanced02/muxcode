// Keyboard/focus helpers shared by the combobox-style modals (command palette, account switcher): the search input keeps focus while
// the list is driven with ↑↓ ↵, so list keys must not fire from other controls (a focused segmented control owns its own ↵ and
// arrows) and must not leak to window listeners of the view underneath (the handoff screen's ↵ / ⌘↵).

import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';

const CONTROL_SELECTOR = 'button, input, textarea, select, a[href], [role="radio"], [role="checkbox"], [role="button"], [role="menuitem"], [contenteditable="true"]';

/** True when `target` is (inside) a focusable control other than `own` (the modal's search input). */
export function isOtherControl(target: EventTarget | null, own: Element | null): boolean {
  if (!(target instanceof Element) || target === own) return false;
  return !!target.closest(CONTROL_SELECTOR);
}

/**
 * onMouseDown for list rows and blank areas: keep focus in the search input. Without it a click on a non-focusable row moves focus to
 * the dialog container, outside the element that listens for ↑↓ ↵, and the keyboard stops driving the list.
 */
export function keepInputFocus(e: ReactMouseEvent): void {
  if (e.button !== 0 || isOtherControl(e.target, null)) return;
  e.preventDefault();
}

/** Mark a list key as handled by the modal: no default action and no propagation to window listeners of the page underneath. */
export function consumeKey(e: ReactKeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
}
