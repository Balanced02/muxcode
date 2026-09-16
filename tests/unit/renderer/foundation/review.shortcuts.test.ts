// @vitest-environment jsdom
// Adversarial review (renderer-foundation): layout-safe shortcut matching, text inputs, sign-in pause, overlay exclusivity.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SHORTCUTS, comboMatches, handleShortcutEvent, installGlobalShortcuts, matchShortcut, registerShortcutHandler,
} from '../../../../src/renderer/src/lib/shortcuts';
import { parseHash } from '../../../../src/renderer/src/lib/router';
import { selectAnyOverlayOpen, useUiStore } from '../../../../src/renderer/src/state/uiStore';

const ev = (o: Partial<KeyboardEventInit>) => new KeyboardEvent('keydown', { metaKey: true, bubbles: true, cancelable: true, ...o });
const like = (o: Partial<Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>>) =>
  ({ key: '', code: '', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, ...o });

const initial = useUiStore.getState();
beforeEach(() => {
  window.history.replaceState(null, '', '/#/home');
  useUiStore.setState({ ...initial, route: { name: 'home' }, query: {} }, true);
});
afterEach(() => {
  window.history.replaceState(null, '', '/');
  document.body.innerHTML = '';
});

describe('layout-safe matching', () => {
  it('matches the typed Latin character, not the physical key, on AZERTY / Dvorak', () => {
    // AZERTY: the physical KeyA position types "q" -> ⌘⇧Q must not open the switcher; the key labelled A (KeyQ) must.
    expect(comboMatches(like({ key: 'q', code: 'KeyA', shiftKey: true }), SHORTCUTS.switcher.combo, true)).toBe(false);
    expect(comboMatches(like({ key: 'A', code: 'KeyQ', shiftKey: true }), SHORTCUTS.switcher.combo, true)).toBe(true);
    // Dvorak: physical KeyK types "t" (⌘T), KeyO types "r" (⌘R) -> neither is the palette / Mission Control.
    expect(matchShortcut(like({ key: 't', code: 'KeyK' }), true)).toBeUndefined();
    expect(matchShortcut(like({ key: 'r', code: 'KeyO' }), true)).toBeUndefined();
    expect(matchShortcut(like({ key: 'k', code: 'KeyV' }), true)).toBe('palette');
    // AZERTY "," sits on KeyM.
    expect(matchShortcut(like({ key: ',', code: 'KeyM' }), true)).toBe('settings');
  });

  it('falls back to the physical key for non-Latin layouts and AZERTY digits', () => {
    expect(matchShortcut(like({ key: 'о', code: 'KeyJ' }), true)).toBe('terminal');   // Cyrillic
    expect(matchShortcut(like({ key: '&', code: 'Digit1' }), true)).toBe('tabChat');   // AZERTY digit row
    expect(matchShortcut(like({ key: 'é', code: 'Digit2' }), true)).toBe('tabFiles');
  });

  it('rejects extra modifiers: ⌥, ⌃⌘ on macOS, and ⌘, / ⌘C without shift mismatches', () => {
    expect(matchShortcut(like({ key: 'k', altKey: true }), true)).toBeUndefined();
    expect(matchShortcut(like({ key: 'f', ctrlKey: true }), true)).toBeUndefined();   // ⌃⌘F is macOS full screen
    expect(matchShortcut(like({ key: 'c' }), true)).toBeUndefined();                   // plain ⌘C stays copy
    expect(matchShortcut(like({ key: 'a' }), true)).toBeUndefined();                   // plain ⌘A stays select-all
    expect(matchShortcut(like({ key: 'k', metaKey: false }), true)).toBeUndefined();
  });
});

describe('dispatch from focused fields', () => {
  it('plain keys typed into inputs never trigger shortcuts; ⌘-combos do', () => {
    const uninstall = installGlobalShortcuts();
    const textarea = document.createElement('textarea');
    document.body.append(textarea);
    textarea.focus();
    for (const key of ['k', 'j', '1', ',', 'Enter', 'Escape']) {
      const e = ev({ key, metaKey: false });
      textarea.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(useUiStore.getState().paletteOpen).toBe(false);
    const cmdK = ev({ key: 'k', code: 'KeyK' });
    textarea.dispatchEvent(cmdK);
    expect(cmdK.defaultPrevented).toBe(true);
    expect(useUiStore.getState().paletteOpen).toBe(true);
    uninstall();
  });

  it('ignores IME composition', () => {
    const e = ev({ key: 'k', isComposing: true });
    expect(handleShortcutEvent(e, true)).toBe(false);
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });
});

describe('sign-in dialog in flight', () => {
  it('pauses default actions and lets the event through; registered handlers still run', () => {
    useUiStore.getState().openSignIn({});
    for (const key of ['k', 'o', ',', 'n']) {
      const e = ev({ key });
      expect(handleShortcutEvent(e, true)).toBe(false);
      expect(e.defaultPrevented).toBe(false);
    }
    const s = useUiStore.getState();
    expect([s.paletteOpen, s.newWorkspaceOpen, s.signIn]).toEqual([false, false, {}]);
    expect(parseHash(window.location.hash).route).toEqual({ name: 'home' });

    const handler = vi.fn(() => true);
    const off = registerShortcutHandler('palette', handler);
    expect(handleShortcutEvent(ev({ key: 'k' }), true)).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
    off();

    useUiStore.getState().closeSignIn();
    expect(handleShortcutEvent(ev({ key: 'k' }), true)).toBe(true);
    expect(useUiStore.getState().paletteOpen).toBe(true);
  });
});

describe('overlay exclusivity (uiStore)', () => {
  it('palette, switcher, New session and New workspace replace each other', () => {
    const ui = useUiStore.getState;
    ui().setNewWorkspaceOpen(true);
    ui().setPaletteOpen(true);
    expect([ui().newWorkspaceOpen, ui().paletteOpen]).toEqual([false, true]);
    ui().setNewWorkspaceOpen(true);
    ui().openSwitcher({ conversationId: 'conv-carer-home' });
    expect([ui().newWorkspaceOpen, ui().switcher]).toEqual([false, { conversationId: 'conv-carer-home' }]);
    ui().setNewWorkspaceOpen(true);
    ui().openNewSession({ projectId: 'proj-harbor' });
    expect([ui().newWorkspaceOpen, ui().newSession, ui().switcher]).toEqual([false, { projectId: 'proj-harbor' }, null]);
    // closing one never opens another
    ui().setPaletteOpen(false);
    expect(ui().newSession).toEqual({ projectId: 'proj-harbor' });
  });

  it('sign-in closes the popover-style overlays but keeps New workspace underneath', () => {
    const ui = useUiStore.getState;
    ui().setNewWorkspaceOpen(true);
    ui().openSignIn({ reloginAccountId: 'acc-claude-ops' });
    expect([ui().newWorkspaceOpen, ui().signIn]).toEqual([true, { reloginAccountId: 'acc-claude-ops' }]);
    ui().closeAllOverlays();
    ui().openNewSession({});
    ui().openSignIn({});
    expect(ui().newSession).toBeNull();
    expect(selectAnyOverlayOpen(ui())).toBe(true);
    ui().closeAllOverlays();
    expect(selectAnyOverlayOpen(ui())).toBe(false);
  });

  it('⌘⇧A outside a session opens the switcher without a conversation; inside a handoff it targets that conversation', () => {
    handleShortcutEvent(ev({ key: 'a', shiftKey: true }), true);
    expect(useUiStore.getState().switcher).toEqual({ conversationId: undefined });
    handleShortcutEvent(ev({ key: 'a', shiftKey: true }), true);
    expect(useUiStore.getState().switcher).toBeNull();
    useUiStore.setState({ route: { name: 'handoff', conversationId: 'c9', toAccountId: 'acc-claude' } });
    handleShortcutEvent(ev({ key: 'a', shiftKey: true }), true);
    expect(useUiStore.getState().switcher).toEqual({ conversationId: 'c9' });
  });

  it('⌘2 on the handoff screen returns to that session on the Files tab', () => {
    useUiStore.setState({ route: { name: 'handoff', conversationId: 'c9', toAccountId: 'acc-claude' } });
    expect(handleShortcutEvent(ev({ key: '2' }), true)).toBe(true);
    expect(parseHash(window.location.hash).route).toEqual({ name: 'session', conversationId: 'c9', tab: 'files' });
  });

  it('a throwing override is logged and falls through to the default action', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const off = registerShortcutHandler('terminal', () => {
      throw new Error('boom');
    });
    const before = useUiStore.getState().terminalOpen;
    const e = ev({ key: 'j' });
    expect(handleShortcutEvent(e, true)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect(useUiStore.getState().terminalOpen).toBe(!before);
    expect(error).toHaveBeenCalled();
    off();
    error.mockRestore();
  });
});
