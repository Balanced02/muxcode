// The owner's keys, as the in-app browser sends them to the page (ARCHITECTURE §5.19a, TF 5.14): a BrowserInputEvent of kind 'key' →
// Input.dispatchKeyEvent parameters. Pure: no Chrome, no Electron.
//
// On macOS Chrome does not turn a key into an editing action by itself when the key comes over CDP: Backspace deletes through the
// text it inserts (none), ⌘A selects nothing and ⌘Z undoes nothing unless the event names the editing COMMAND the Mac's key bindings
// would have run (TF 5.14 [E]: Backspace with ['deleteBackward'] deletes exactly one character, ⌘A needs ['selectAll'], ⌘Z ['undo']).
// The table below is those bindings.
//
// MAC_EDITING_COMMANDS is a port of playwright-core 1.63's `macEditingCommands` (packages/playwright-core/src/server/macEditingCommands.ts):
//
//   Copyright (c) Microsoft Corporation.
//
//   Licensed under the Apache License, Version 2.0 (the "License");
//   you may not use this file except in compliance with the License.
//   You may obtain a copy of the License at
//
//       http://www.apache.org/licenses/LICENSE-2.0
//
//   Unless required by applicable law or agreed to in writing, software
//   distributed under the License is distributed on an "AS IS" BASIS,
//   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//   See the License for the specific language governing permissions and
//   limitations under the License.
//
// Changes from the original: the selectors' trailing ':' is stripped once here rather than per key, and entries that insert text
// ('insert…') are dropped, as Playwright drops them when it sends the commands (the key's own `text` inserts it). Copy, cut and paste are
// dropped too: the in-app browser's clipboard is the Mac's, handled by clipboard.ts, never Chrome's.

import { BROWSER_MODIFIERS, type BrowserInputEvent } from '@shared/browser';

const RAW_MAC_EDITING_COMMANDS: Record<string, string | string[]> = {
  'Backspace': 'deleteBackward:',
  'Enter': 'insertNewline:',
  'NumpadEnter': 'insertNewline:',
  'Escape': 'cancelOperation:',
  'ArrowUp': 'moveUp:',
  'ArrowDown': 'moveDown:',
  'ArrowLeft': 'moveLeft:',
  'ArrowRight': 'moveRight:',
  'F5': 'complete:',
  'Delete': 'deleteForward:',
  'Home': 'scrollToBeginningOfDocument:',
  'End': 'scrollToEndOfDocument:',
  'PageUp': 'scrollPageUp:',
  'PageDown': 'scrollPageDown:',
  'Shift+Backspace': 'deleteBackward:',
  'Shift+Enter': 'insertNewline:',
  'Shift+NumpadEnter': 'insertNewline:',
  'Shift+Escape': 'cancelOperation:',
  'Shift+ArrowUp': 'moveUpAndModifySelection:',
  'Shift+ArrowDown': 'moveDownAndModifySelection:',
  'Shift+ArrowLeft': 'moveLeftAndModifySelection:',
  'Shift+ArrowRight': 'moveRightAndModifySelection:',
  'Shift+F5': 'complete:',
  'Shift+Delete': 'deleteForward:',
  'Shift+Home': 'moveToBeginningOfDocumentAndModifySelection:',
  'Shift+End': 'moveToEndOfDocumentAndModifySelection:',
  'Shift+PageUp': 'pageUpAndModifySelection:',
  'Shift+PageDown': 'pageDownAndModifySelection:',
  'Shift+Numpad5': 'delete:',
  'Control+Tab': 'selectNextKeyView:',
  'Control+Enter': 'insertLineBreak:',
  'Control+NumpadEnter': 'insertLineBreak:',
  'Control+Quote': 'insertSingleQuoteIgnoringSubstitution:',
  'Control+KeyA': 'moveToBeginningOfParagraph:',
  'Control+KeyB': 'moveBackward:',
  'Control+KeyD': 'deleteForward:',
  'Control+KeyE': 'moveToEndOfParagraph:',
  'Control+KeyF': 'moveForward:',
  'Control+KeyH': 'deleteBackward:',
  'Control+KeyK': 'deleteToEndOfParagraph:',
  'Control+KeyL': 'centerSelectionInVisibleArea:',
  'Control+KeyN': 'moveDown:',
  'Control+KeyO': ['insertNewlineIgnoringFieldEditor:', 'moveBackward:'],
  'Control+KeyP': 'moveUp:',
  'Control+KeyT': 'transpose:',
  'Control+KeyV': 'pageDown:',
  'Control+KeyY': 'yank:',
  'Control+Backspace': 'deleteBackwardByDecomposingPreviousCharacter:',
  'Control+ArrowUp': 'scrollPageUp:',
  'Control+ArrowDown': 'scrollPageDown:',
  'Control+ArrowLeft': 'moveToLeftEndOfLine:',
  'Control+ArrowRight': 'moveToRightEndOfLine:',
  'Shift+Control+Enter': 'insertLineBreak:',
  'Shift+Control+NumpadEnter': 'insertLineBreak:',
  'Shift+Control+Tab': 'selectPreviousKeyView:',
  'Shift+Control+Quote': 'insertDoubleQuoteIgnoringSubstitution:',
  'Shift+Control+KeyA': 'moveToBeginningOfParagraphAndModifySelection:',
  'Shift+Control+KeyB': 'moveBackwardAndModifySelection:',
  'Shift+Control+KeyE': 'moveToEndOfParagraphAndModifySelection:',
  'Shift+Control+KeyF': 'moveForwardAndModifySelection:',
  'Shift+Control+KeyN': 'moveDownAndModifySelection:',
  'Shift+Control+KeyP': 'moveUpAndModifySelection:',
  'Shift+Control+KeyV': 'pageDownAndModifySelection:',
  'Shift+Control+Backspace': 'deleteBackwardByDecomposingPreviousCharacter:',
  'Shift+Control+ArrowUp': 'scrollPageUp:',
  'Shift+Control+ArrowDown': 'scrollPageDown:',
  'Shift+Control+ArrowLeft': 'moveToLeftEndOfLineAndModifySelection:',
  'Shift+Control+ArrowRight': 'moveToRightEndOfLineAndModifySelection:',
  'Alt+Backspace': 'deleteWordBackward:',
  'Alt+Enter': 'insertNewlineIgnoringFieldEditor:',
  'Alt+NumpadEnter': 'insertNewlineIgnoringFieldEditor:',
  'Alt+Escape': 'complete:',
  'Alt+ArrowUp': ['moveBackward:', 'moveToBeginningOfParagraph:'],
  'Alt+ArrowDown': ['moveForward:', 'moveToEndOfParagraph:'],
  'Alt+ArrowLeft': 'moveWordLeft:',
  'Alt+ArrowRight': 'moveWordRight:',
  'Alt+Delete': 'deleteWordForward:',
  'Alt+PageUp': 'pageUp:',
  'Alt+PageDown': 'pageDown:',
  'Shift+Alt+Backspace': 'deleteWordBackward:',
  'Shift+Alt+Enter': 'insertNewlineIgnoringFieldEditor:',
  'Shift+Alt+NumpadEnter': 'insertNewlineIgnoringFieldEditor:',
  'Shift+Alt+Escape': 'complete:',
  'Shift+Alt+ArrowUp': 'moveParagraphBackwardAndModifySelection:',
  'Shift+Alt+ArrowDown': 'moveParagraphForwardAndModifySelection:',
  'Shift+Alt+ArrowLeft': 'moveWordLeftAndModifySelection:',
  'Shift+Alt+ArrowRight': 'moveWordRightAndModifySelection:',
  'Shift+Alt+Delete': 'deleteWordForward:',
  'Shift+Alt+PageUp': 'pageUp:',
  'Shift+Alt+PageDown': 'pageDown:',
  'Control+Alt+KeyB': 'moveWordBackward:',
  'Control+Alt+KeyF': 'moveWordForward:',
  'Control+Alt+Backspace': 'deleteWordBackward:',
  'Shift+Control+Alt+KeyB': 'moveWordBackwardAndModifySelection:',
  'Shift+Control+Alt+KeyF': 'moveWordForwardAndModifySelection:',
  'Shift+Control+Alt+Backspace': 'deleteWordBackward:',
  'Meta+NumpadSubtract': 'cancel:',
  'Meta+Backspace': 'deleteToBeginningOfLine:',
  'Meta+ArrowUp': 'moveToBeginningOfDocument:',
  'Meta+ArrowDown': 'moveToEndOfDocument:',
  'Meta+ArrowLeft': 'moveToLeftEndOfLine:',
  'Meta+ArrowRight': 'moveToRightEndOfLine:',
  'Shift+Meta+NumpadSubtract': 'cancel:',
  'Shift+Meta+Backspace': 'deleteToBeginningOfLine:',
  'Shift+Meta+ArrowUp': 'moveToBeginningOfDocumentAndModifySelection:',
  'Shift+Meta+ArrowDown': 'moveToEndOfDocumentAndModifySelection:',
  'Shift+Meta+ArrowLeft': 'moveToLeftEndOfLineAndModifySelection:',
  'Shift+Meta+ArrowRight': 'moveToRightEndOfLineAndModifySelection:',
  'Meta+KeyA': 'selectAll:',
  'Meta+KeyC': 'copy:',
  'Meta+KeyX': 'cut:',
  'Meta+KeyV': 'paste:',
  'Meta+KeyZ': 'undo:',
  'Shift+Meta+KeyZ': 'redo:',
};

/** The clipboard's own commands: the Mac's clipboard is handled by clipboard.ts, never Chrome's (§5.19a). */
const CLIPBOARD_COMMANDS = new Set(['copy', 'cut', 'paste']);

/** Shortcut ("Shift+Meta+KeyZ") → the editing commands CDP's keyDown takes, without the ':' and without text inserts. */
export const MAC_EDITING_COMMANDS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(RAW_MAC_EDITING_COMMANDS)
    .map(([shortcut, raw]) => [
      shortcut,
      (Array.isArray(raw) ? raw : [raw]).filter((c) => !c.startsWith('insert')).map((c) => c.replace(/:$/, '')).filter((c) => !CLIPBOARD_COMMANDS.has(c)),
    ] as const)
    .filter(([, commands]) => commands.length > 0),
);

/**
 * The editing commands for a key: the shortcut is built Shift, Control, Alt, Meta, then the code ("Shift+Meta+KeyZ"), as Playwright does.
 * `commandCode` is the physical code, except that a key producing one ASCII letter uses that letter ("KeyA") — so ⌘A selects all on an
 * AZERTY or Dvorak keyboard too, where the key labelled A is not the KeyA position.
 */
export function macCommandsFor(commandCode: string, modifiers: number): string[] {
  const parts: string[] = [];
  if (modifiers & BROWSER_MODIFIERS.shift) parts.push('Shift');
  if (modifiers & BROWSER_MODIFIERS.ctrl) parts.push('Control');
  if (modifiers & BROWSER_MODIFIERS.alt) parts.push('Alt');
  if (modifiers & BROWSER_MODIFIERS.meta) parts.push('Meta');
  parts.push(commandCode);
  return [...(MAC_EDITING_COMMANDS.get(parts.join('+')) ?? [])];
}

type KeyEvent = Extract<BrowserInputEvent, { kind: 'key' }>;

/** The code a key's editing commands are looked up by (see macCommandsFor). */
export function commandCodeOf(ev: Pick<KeyEvent, 'key' | 'code'>): string {
  if (/^[a-zA-Z]$/.test(ev.key)) return `Key${ev.key.toUpperCase()}`;
  return ev.code || ev.key;
}

/** ⌘C / ⌘X / ⌘V: the clipboard channel owns them (clipboard.ts), so the key channel never sends them to the page as keys. */
export function isClipboardCombo(ev: Pick<KeyEvent, 'key' | 'code' | 'modifiers'>): boolean {
  if ((ev.modifiers & BROWSER_MODIFIERS.meta) === 0 || (ev.modifiers & BROWSER_MODIFIERS.ctrl) !== 0) return false;
  const code = commandCodeOf(ev);
  return code === 'KeyC' || code === 'KeyX' || code === 'KeyV';
}

export interface CdpKeyParams {
  type: 'keyDown' | 'rawKeyDown' | 'keyUp';
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: number;
  location: number;
  isKeypad: boolean;
  autoRepeat: boolean;
  text?: string;
  unmodifiedText?: string;
  commands?: string[];
}

/**
 * Input.dispatchKeyEvent parameters for an owner key, or undefined when the key must not go to the page as a key (⌘C / ⌘X / ⌘V, which
 * are the clipboard channel's). A down with text is 'keyDown' (it types), without text 'rawKeyDown'; text and commands only ever go on a
 * down.
 */
export function cdpKeyParams(ev: KeyEvent, o: { mac?: boolean } = {}): CdpKeyParams | undefined {
  if (isClipboardCombo(ev)) return undefined;
  const base = {
    key: ev.key,
    code: ev.code,
    windowsVirtualKeyCode: ev.keyCode,
    modifiers: ev.modifiers,
    location: ev.location,
    isKeypad: ev.location === 3,
    autoRepeat: ev.repeat,
  };
  if (ev.type === 'up') return { type: 'keyUp', ...base };
  const text = ev.text || undefined;
  const commands = (o.mac ?? true) ? macCommandsFor(commandCodeOf(ev), ev.modifiers) : [];
  return {
    type: text ? 'keyDown' : 'rawKeyDown',
    ...base,
    ...(text ? { text, unmodifiedText: text } : {}),
    ...(commands.length ? { commands } : {}),
  };
}
