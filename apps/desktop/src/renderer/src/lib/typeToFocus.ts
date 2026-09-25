// Type to focus (DESIGN §4 Composer, §7): on a session's Chat tab, a printable key pressed while the composer is NOT focused focuses it,
// and the character lands in it. The listener only moves focus during keydown; Chromium then delivers the character to the newly
// focused textarea itself, so IME, undo and the "/" and "@" menus behave exactly as if the owner had clicked the input first.
//
// Pure predicates (tested without a browser) plus the React hook the chat column installs (components/session/ChatSurface.tsx).
// Nothing here steals a key another handler wants: it runs in the bubble phase on window, after every element handler and the
// global shortcut registry, and stands down for a prevented event, a modifier, a text field, a typeahead widget or any open layer.

import { useEffect, useRef } from 'react';
import { selectAnyOverlayOpen, useUiStore } from '../state/uiStore';
import { BROWSER_SURFACE_ATTR, OPEN_LAYER_SELECTOR } from './shortcuts';

/**
 * Text entry of any kind: the key already goes where it belongs (the terminal's xterm textarea and Monaco included). The in-app
 * browser counts as a whole (§5.19a): a key typed into its page, its address bar or at one of its buttons is the browser's, and the
 * browser dock sits on the Chat tab right next to the composer.
 */
export const TYPE_TO_FOCUS_EDITABLE = [
  'input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])', '[role="textbox"]', '[role="searchbox"]',
  '.xterm', '.monaco-editor', `[${BROWSER_SURFACE_ATTR}]`,
].join(', ');
/** Widgets that use printable keys themselves (typeahead, a radio group's letter keys). */
export const TYPE_TO_FOCUS_TYPEAHEAD = [
  '[role="listbox"]', '[role="tree"]', '[role="treegrid"]', '[role="menu"]', '[role="menubar"]', '[role="grid"]', '[role="combobox"]',
  '[role="radiogroup"]',
].join(', ');

type KeyLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'isComposing' | 'defaultPrevented'> & { keyCode?: number; repeat?: boolean };

/**
 * One printable character other than space, with no ⌘, ⌃ or ⌥ (⇧ is fine: it is how capitals and "?" are typed), not part of an IME
 * composition (keyCode 229 is Chromium's "the IME has it"), not an auto-repeat, and not already handled by someone else.
 *
 * An auto-repeat is never a fresh keystroke: a key held from a ⌘-shortcut (⌘J, ⌘ released first) or from inside a layer that has just
 * closed would otherwise start typing into the composer. A letter held on the page loses nothing: its first press moves the focus, and
 * the repeats that follow are the textarea's own.
 */
export function isTypeToFocusKey(e: KeyLike): boolean {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  const key = e.key;
  if (typeof key !== 'string' || key === ' ') return false;
  if ([...key].length !== 1) return false;   // "Enter", "Tab", "ArrowUp", "Dead", "Process", "F2"…
  return !/[\p{Cc}\p{Cf}\p{Z}]/u.test(key);  // control characters and any other kind of space
}

/** A tooltip is not a layer that owns the keyboard; any other Radix popper (a popover, a select, a menu) is. */
function popperOpen(doc: Document): boolean {
  for (const w of doc.querySelectorAll('[data-radix-popper-content-wrapper]')) if (!w.querySelector('[role="tooltip"]')) return true;
  return false;
}

/** Marks the session's chat column (ChatSurface). */
export const CHAT_SURFACE_ATTR = 'data-chat-surface';

/**
 * A layer role that is really part of the chat column: the permission / question card above the composer is an alertdialog, but an
 * inline, non-modal one (`aria-modal="false"`) sitting in the column. It must not switch type-to-focus off for exactly the turns where
 * the owner most wants to type (feedback on a plan, "no, do X instead"). The same goes for a page's dialog card inside an in-app
 * browser (§5.19a; the dock sits beside the chat): it belongs to that browser, not to the window. A non-modal dialog outside both (the
 * Changes panel's diff drawer, portalled over the chat) is still a layer.
 */
function inlineInChat(el: Element): boolean {
  return el.getAttribute('aria-modal') === 'false' && !!el.closest(`[${CHAT_SURFACE_ATTR}], [${BROWSER_SURFACE_ATTR}]`);
}

/** A dialog, alert, menu, open list or popover is open, or one of the app's overlays (palette, switcher, sign-in, new session / project). */
export function typeToFocusLayerOpen(doc: Document): boolean {
  if (selectAnyOverlayOpen(useUiStore.getState())) return true;
  for (const el of doc.querySelectorAll(OPEN_LAYER_SELECTOR)) if (!inlineInChat(el)) return true;
  return popperOpen(doc);
}

/** The key's target, and whatever has focus, are neither a text field nor a typeahead widget; and no layer is open. */
export function typeToFocusTarget(target: EventTarget | null, doc: Document): boolean {
  for (const node of [target, doc.activeElement]) {
    if (!(node instanceof Element)) continue;
    if (node.closest(TYPE_TO_FOCUS_EDITABLE) || node.closest(TYPE_TO_FOCUS_TYPEAHEAD)) return false;
  }
  return !typeToFocusLayerOpen(doc);
}

/** Both of the above: this keydown should move focus to the composer. */
export function shouldTypeToFocus(e: KeyLike & Pick<KeyboardEvent, 'target'>, doc: Document = document): boolean {
  return isTypeToFocusKey(e) && typeToFocusTarget(e.target, doc);
}

/**
 * While `enabled`, a window keydown (bubble phase) that passes shouldTypeToFocus calls `focus()` synchronously, without preventing the
 * event: the focus moves before the character is inserted, so the character goes into what now has focus. `focus` returns false when it
 * could not take the focus (no composer, a disabled one).
 */
export function useTypeToFocus(enabled: boolean, focus: () => boolean): void {
  const ref = useRef(focus);
  ref.current = focus;
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (!shouldTypeToFocus(e)) return;
      ref.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}
