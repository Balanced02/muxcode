// @vitest-environment jsdom
// lib/typeToFocus.ts: which keys and which targets make a keydown move focus to the composer (DESIGN §4 Composer "Type to focus").
import { afterEach, describe, expect, it } from 'vitest';
import { isTypeToFocusKey, shouldTypeToFocus, typeToFocusTarget } from '../../../../src/renderer/src/lib/typeToFocus';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';

const key = (k: string, o: Partial<KeyboardEvent> & { keyCode?: number } = {}) => ({
  key: k, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, defaultPrevented: false, ...o,
});

afterEach(() => {
  document.body.innerHTML = '';
  useUiStore.getState().closeAllOverlays();
});

describe('isTypeToFocusKey', () => {
  it('takes one printable character, shifted or not', () => {
    for (const k of ['h', 'H', '/', '@', '?', '1', 'é', 'ß', 'л', '😀', '.']) expect(isTypeToFocusKey(key(k)), k).toBe(true);
    expect(isTypeToFocusKey(key('A', { shiftKey: true }))).toBe(true);
  });

  it('never space, a named key, a dead key or an IME composition', () => {
    for (const k of [' ', 'Enter', 'Tab', 'Escape', 'ArrowUp', 'Backspace', 'Dead', 'Process', 'F2', 'Unidentified', '', '\u00a0', '\u200b']) {
      expect(isTypeToFocusKey(key(k)), JSON.stringify(k)).toBe(false);
    }
    expect(isTypeToFocusKey(key('a', { isComposing: true }))).toBe(false);
    expect(isTypeToFocusKey(key('a', { keyCode: 229 }))).toBe(false);
  });

  it('never an auto-repeat (a key still held from a ⌘-shortcut, or from inside a layer that just closed)', () => {
    expect(isTypeToFocusKey(key('j', { repeat: true }))).toBe(false);
    expect(isTypeToFocusKey(key('j', { repeat: false }))).toBe(true);
  });

  it('never with ⌘, ⌃ or ⌥ (shortcuts, and Option\'s special characters), nor an event someone already handled', () => {
    expect(isTypeToFocusKey(key('k', { metaKey: true }))).toBe(false);
    expect(isTypeToFocusKey(key('p', { ctrlKey: true }))).toBe(false);
    expect(isTypeToFocusKey(key('å', { altKey: true }))).toBe(false);
    expect(isTypeToFocusKey(key('a', { defaultPrevented: true }))).toBe(false);
  });
});

describe('typeToFocusTarget', () => {
  const add = (html: string) => {
    const host = document.createElement('div');
    host.innerHTML = html;
    document.body.appendChild(host);
    return host;
  };

  it('the page itself, a transcript element or a button: yes', () => {
    const host = add('<div data-testid="transcript" tabindex="-1"><p id="p">text</p></div><button id="b">Allow</button>');
    expect(typeToFocusTarget(document.body, document)).toBe(true);
    expect(typeToFocusTarget(host.querySelector('#p'), document)).toBe(true);
    expect(typeToFocusTarget(host.querySelector('#b'), document)).toBe(true);
    expect(typeToFocusTarget(null, document)).toBe(true);
  });

  it('any text field — the composer, the commit box, a search box, the terminal, the code editor, a contenteditable: no', () => {
    const host = add([
      '<textarea id="t"></textarea>', '<input id="i" />', '<select id="s"><option>a</option></select>',
      '<div contenteditable="true"><span id="ce">x</span></div>', '<div class="xterm"><textarea id="x"></textarea><div id="xrow"></div></div>',
      '<div class="monaco-editor"><div id="m"></div></div>', '<div role="textbox" id="rt"></div>',
    ].join(''));
    for (const id of ['t', 'i', 's', 'ce', 'x', 'xrow', 'm', 'rt']) expect(typeToFocusTarget(host.querySelector(`#${id}`), document), id).toBe(false);
  });

  it('inside a typeahead widget (listbox, tree, menu, grid, combobox, radio group): no', () => {
    const host = add([
      '<div role="tree"><div role="treeitem" id="tree">a</div></div>', '<div role="grid"><div id="grid">a</div></div>',
      '<button role="combobox" id="combo">Account</button>', '<div role="radiogroup"><button role="radio" id="radio">Yes</button></div>',
    ].join(''));
    for (const id of ['tree', 'grid', 'combo', 'radio']) expect(typeToFocusTarget(host.querySelector(`#${id}`), document), id).toBe(false);
  });

  it('whatever the target, focus in a text field wins', () => {
    const host = add('<input id="i" />');
    (host.querySelector('#i') as HTMLInputElement).focus();
    expect(typeToFocusTarget(document.body, document)).toBe(false);
  });

  it('an open dialog, alert, menu, list or popover blocks it; a tooltip or an inline listbox does not', () => {
    for (const layer of ['<div role="dialog"></div>', '<div role="alertdialog"></div>', '<div role="menu"></div>', '<ul role="listbox"></ul>',
      '<div data-radix-popper-content-wrapper><div>popover</div></div>']) {
      const host = add(layer);
      expect(typeToFocusTarget(document.body, document), layer).toBe(false);
      host.remove();
    }
    add('<div data-radix-popper-content-wrapper><div role="tooltip">Send</div></div><ul role="listbox" data-inline-listbox></ul>');
    expect(typeToFocusTarget(document.body, document)).toBe(true);
  });

  it('the inline, non-modal permission / question card inside the chat column is not a layer; the same role anywhere else is', () => {
    const chat = add('<div data-chat-surface><div role="alertdialog" aria-modal="false"><button id="allow">Allow</button></div></div>');
    expect(typeToFocusTarget(document.body, document)).toBe(true);
    expect(typeToFocusTarget(chat.querySelector('#allow'), document)).toBe(true);
    // A modal alert inside the column still blocks it…
    const modal = add('<div data-chat-surface><div role="alertdialog"></div></div>');
    expect(typeToFocusTarget(document.body, document)).toBe(false);
    modal.remove();
    // …and so does a non-modal dialog outside it (the diff drawer, portalled over the chat).
    add('<div role="dialog" aria-modal="false"></div>');
    expect(typeToFocusTarget(document.body, document)).toBe(false);
  });

  it('one of the app\'s own overlays (the palette, the switcher…) blocks it', () => {
    useUiStore.getState().setPaletteOpen(true);
    expect(typeToFocusTarget(document.body, document)).toBe(false);
  });

  it('shouldTypeToFocus is both', () => {
    expect(shouldTypeToFocus({ ...key('h'), target: document.body })).toBe(true);
    expect(shouldTypeToFocus({ ...key(' '), target: document.body })).toBe(false);
    const input = add('<input />').querySelector('input')!;
    expect(shouldTypeToFocus({ ...key('h'), target: input })).toBe(false);
  });
});
