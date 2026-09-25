// The in-app browser's input mapping (ARCHITECTURE §5.19a, DESIGN §6.14 · §7; TF 5.14). Pure: DOM event fields in, BrowserInputEvent
// fields out, plus the keyboard routing that decides whose a key is — the browser's own chrome (⌘L, ⌘R, ⌘T, ⌘W, ⌘[ / ⌘]), the
// clipboard channel (⌘C / ⌘X / ⌘V), MuxCode (its registry shortcuts and the system's), or the page (everything else).
//
// Coordinates: the page is drawn into a canvas box with the frame's own aspect, so a point maps by one ratio, viewport CSS px over the
// canvas's CSS width. Both clientX and the canvas rect are MuxCode CSS px, so the ratio is the same at every MuxCode zoom step.

import { BROWSER_MODIFIERS, type BrowserInputEvent, type BrowserMouseButton } from '@shared/browser';
import type { BrowserCommand } from '../../../lib/browserSurfaces';
import { isMacPlatform, matchShortcut, PAGE_OWNED_SHORTCUTS } from '../../../lib/shortcuts';

type ModifierKeys = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
type KeyLike = ModifierKeys & { key: string; code: string };

/** CDP's modifier mask: alt 1 | ctrl 2 | meta 4 | shift 8. */
export function modifiersOf(e: ModifierKeys): number {
  return (e.altKey ? BROWSER_MODIFIERS.alt : 0) | (e.ctrlKey ? BROWSER_MODIFIERS.ctrl : 0)
    | (e.metaKey ? BROWSER_MODIFIERS.meta : 0) | (e.shiftKey ? BROWSER_MODIFIERS.shift : 0);
}

const BUTTONS: readonly BrowserMouseButton[] = ['left', 'middle', 'right', 'back', 'forward'];

/** DOM MouseEvent.button (0 left, 1 middle, 2 right, 3 back, 4 forward) → the CDP button name. */
export function mouseButtonOf(button: number): BrowserMouseButton {
  return BUTTONS[button] ?? 'none';
}

/** The OS click count (DOM `detail`) for a press or release: 1..4 (a fifth quick click is still a quadruple one to the page). */
export function clickCountOf(detail: number): number {
  return Number.isFinite(detail) ? Math.min(4, Math.max(1, Math.round(detail))) : 1;
}

/** DOM MouseEvent.buttons, clamped to the five buttons CDP knows (1 left, 2 right, 4 middle, 8 back, 16 forward). */
export const buttonsOf = (buttons: number): number => (Number.isInteger(buttons) ? buttons & 31 : 0);

/** Where the page is drawn: the canvas's CSS box, and the page viewport (CSS px) of the frame drawn in it. */
export interface FrameSpace {
  left: number;
  top: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

/** A point on the canvas in page CSS px. Unclamped: a drag that leaves the canvas keeps going, like in a browser. */
export function pagePoint(clientX: number, clientY: number, space: FrameSpace): { x: number; y: number } {
  const sx = space.width > 0 ? space.viewportWidth / space.width : 1;
  const sy = space.height > 0 ? space.viewportHeight / space.height : 1;
  return { x: (clientX - space.left) * sx, y: (clientY - space.top) * sy };
}

/** One wheel "line" (deltaMode 1), as Chromium scrolls it. */
export const WHEEL_LINE_PX = 40;

/**
 * A wheel event's deltas in MuxCode CSS px (deltaMode 0 px, 1 lines, 2 pages of the canvas's height), then scaled to page px by the
 * same ratio as a point: the page moves under the fingers by as much as the trackpad moved.
 */
export function wheelDelta(e: { deltaX: number; deltaY: number; deltaMode: number }, space: FrameSpace): { deltaX: number; deltaY: number } {
  const unit = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? space.height : 1;
  const k = space.width > 0 ? space.viewportWidth / space.width : 1;
  const d = (v: number) => (Number.isFinite(v) ? v * unit * k : 0);
  return { deltaX: d(e.deltaX), deltaY: d(e.deltaY) };
}

/** The platform's command modifier alone (⌘ on a Mac; ⌘ or Ctrl elsewhere, as lib/shortcuts.ts reads them). */
function commandOnly(e: ModifierKeys, mac: boolean): boolean {
  return (mac ? e.metaKey && !e.ctrlKey : e.metaKey || e.ctrlKey) && !e.altKey;
}

const KEY_BY_CODE: Readonly<Record<string, string>> = { BracketLeft: '[', BracketRight: ']', Backquote: '`', Space: ' ' };

/**
 * The character a combo is matched by: the typed one when it is a Latin letter, a bracket or the backquote (so AZERTY's ⌘A is where
 * its A is), else the physical key's (a Cyrillic layout's ⌘L is still ⌘L).
 */
function comboKey(e: KeyLike): string {
  const key = (e.key ?? '').toLowerCase();
  if (/^[a-z[\]`]$/.test(key)) return key;
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  return KEY_BY_CODE[e.code] ?? key;
}

/** The browser's own keys (DESIGN §7), scoped to a focused browser surface: ⌘L / F6, ⌘R, ⌘⇧R, ⌘T, ⌘W, ⌘[ and ⌘]. */
export function browserCommandFor(e: KeyLike, mac = isMacPlatform()): BrowserCommand | undefined {
  if (e.key === 'F6' && !e.metaKey && !e.ctrlKey && !e.altKey) return 'focusAddress';
  if (!commandOnly(e, mac)) return undefined;
  const k = comboKey(e);
  if (e.shiftKey) return k === 'r' ? 'hardReload' : undefined;
  switch (k) {
    case 'l': return 'focusAddress';
    case 'r': return 'reload';
    case 't': return 'newTab';
    case 'w': return 'closeTab';
    case '[': return 'back';
    case ']': return 'forward';
    default: return undefined;
  }
}

/** ⌘C / ⌘X / ⌘V (and ⌥⇧⌘V, paste and match style): the page's selection and the system clipboard, never Chrome's (TF 5.14). */
export function clipboardActionFor(e: KeyLike, mac = isMacPlatform()): 'copy' | 'cut' | 'paste' | undefined {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.metaKey || e.ctrlKey;
  if (!mod) return undefined;
  const k = comboKey(e);
  if (e.altKey && e.shiftKey) return k === 'v' ? 'paste' : undefined;
  if (e.altKey || e.shiftKey) return undefined;
  return k === 'c' ? 'copy' : k === 'x' ? 'cut' : k === 'v' ? 'paste' : undefined;
}

/**
 * Combos MuxCode keeps while its page has the focus: every registry shortcut but the page's own (⌘[, ⌘F, ⌘K), and the system's —
 * ⌘Q, ⌘H, ⌥⌘H, ⌘M, ⇧⌘W, ⌃⌘F, ⌘` and ⌃⌘Space (Edit › Emoji & Symbols, whose picker types into the page through the sink). These are
 * let through unprevented, so the registry or the native menu runs them.
 */
export function appKeepsCombo(e: KeyLike, mac = isMacPlatform()): boolean {
  const id = matchShortcut(e, mac);
  if (id && !PAGE_OWNED_SHORTCUTS.has(id)) return true;
  if (!e.metaKey) return false;
  const k = comboKey(e);
  const { altKey: alt, ctrlKey: ctrl, shiftKey: shift } = e;
  if (ctrl && !alt && !shift) return k === 'f' || k === ' ' || e.code === 'Space';
  if (ctrl) return false;
  if (alt) return !shift && k === 'h';
  if (shift) return k === 'w' || k === '`';
  return k === 'q' || k === 'h' || k === 'm' || k === '`';
}

type KeyEventLike = KeyLike & { keyCode: number; location: number; repeat: boolean };

/** Named keys have multi-character `key` values ("Enter", "ArrowLeft", "Dead"); a character is one code point and no control. */
function isCharacter(key: string): boolean {
  return [...key].length === 1 && !/[\p{Cc}]/u.test(key);
}

/**
 * The key event the page gets, or undefined when it cannot be sent (no key name). `text` rides on a press only: "\r" for Enter (TF
 * 5.14: that is what types a newline and submits a form), the character itself for one printable key without ⌘ or ⌃ (⇧ capitals and
 * ⌥ characters included), and nothing for named keys, which act through their key/code (and on macOS main's editing commands).
 */
export function keyEventFor(e: KeyEventLike, type: 'down' | 'up'): Extract<BrowserInputEvent, { kind: 'key' }> | undefined {
  const key = typeof e.key === 'string' ? e.key : '';
  if (!key || key.length > 32) return undefined;
  const event: Extract<BrowserInputEvent, { kind: 'key' }> = {
    kind: 'key',
    type,
    key,
    code: typeof e.code === 'string' ? e.code.slice(0, 32) : '',
    keyCode: Number.isInteger(e.keyCode) && e.keyCode >= 0 && e.keyCode <= 65_535 ? e.keyCode : 0,
    location: (e.location === 1 || e.location === 2 || e.location === 3 ? e.location : 0),
    repeat: !!e.repeat,
    modifiers: modifiersOf(e),
  };
  if (type === 'down') {
    if (key === 'Enter') event.text = '\r';
    else if (!e.metaKey && !e.ctrlKey && isCharacter(key)) event.text = key;
  }
  return event;
}

/** A keydown the page must not see: part of an IME composition (keyCode 229 is Chromium's "the IME has it"). */
export function isImeKey(e: { isComposing?: boolean; keyCode?: number; key?: string }): boolean {
  return !!e.isComposing || e.keyCode === 229 || e.key === 'Process';
}
