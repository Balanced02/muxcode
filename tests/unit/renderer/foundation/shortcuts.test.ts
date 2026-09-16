// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SHORTCUTS, comboMatches, handleShortcutEvent, installGlobalShortcuts, matchShortcut, registerShortcutHandler, shortcutGlyph,
} from '../../../../src/renderer/src/lib/shortcuts';
import { parseHash } from '../../../../src/renderer/src/lib/router';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';

const key = (k: string, o: Partial<KeyboardEventInit> = {}) =>
  new KeyboardEvent('keydown', { key: k, metaKey: true, bubbles: true, cancelable: true, ...o });

const initial = useUiStore.getState();

beforeEach(() => {
  window.history.replaceState(null, '', '/#/home');
  useUiStore.setState({ ...initial, route: { name: 'home' }, query: {} }, true);
  useProjectsStore.setState({ selectedProjectId: undefined, selectedConversationId: undefined });
});
afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('shortcut matching (DESIGN §7)', () => {
  it('maps every design shortcut to a glyph', () => {
    expect(Object.fromEntries(Object.values(SHORTCUTS).map((s) => [s.id, s.glyph]))).toEqual({
      palette: '⌘K', switcher: '⌘⇧A', newSession: '⌘⇧N', newWorkspace: '⌘N', search: '⌘F', terminal: '⌘J', rightPanel: '⌘⇧C',
      mission: '⌘O', settings: '⌘,', back: '⌘[', tabChat: '⌘1', tabFiles: '⌘2', tabGit: '⌘3', tabTasks: '⌘4', tabTerminal: '⌘5',
      tabAgents: '⌘6',
    });
    expect(shortcutGlyph('switcher')).toBe('⌘⇧A');
  });

  it('distinguishes shift and requires the platform modifier', () => {
    expect(matchShortcut(key('n'), true)).toBe('newWorkspace');
    expect(matchShortcut(key('N', { shiftKey: true }), true)).toBe('newSession');
    expect(matchShortcut(key('k', { shiftKey: true }), true)).toBeUndefined();
    expect(matchShortcut(key('k', { metaKey: false }), true)).toBeUndefined();
    expect(matchShortcut(key('k', { metaKey: false, ctrlKey: true }), true)).toBeUndefined();   // Ctrl+K is not ⌘K on macOS
    expect(matchShortcut(key('k', { metaKey: false, ctrlKey: true }), false)).toBe('palette');
    expect(matchShortcut(key(',', { code: 'Comma' }), true)).toBe('settings');
    expect(matchShortcut(key('3', { code: 'Digit3' }), true)).toBe('tabGit');
    // non-QWERTY layouts: code fallback
    expect(comboMatches({ key: 'л', code: 'KeyK', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, SHORTCUTS.palette.combo, true)).toBe(true);
  });
});

describe('shortcut dispatch to uiStore', () => {
  it('toggles the palette and closes other overlays', () => {
    useUiStore.getState().openSwitcher({ conversationId: 'c1' });
    expect(handleShortcutEvent(key('k'), true)).toBe(true);
    expect(useUiStore.getState().paletteOpen).toBe(true);
    expect(useUiStore.getState().switcher).toBeNull();
    handleShortcutEvent(key('k'), true);
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });

  it('opens the switcher for the session in the route, and new session for the selected project', () => {
    useUiStore.setState({ route: { name: 'session', conversationId: 'conv-carer-home', tab: 'chat' } });
    handleShortcutEvent(key('a', { shiftKey: true }), true);
    expect(useUiStore.getState().switcher).toEqual({ conversationId: 'conv-carer-home' });

    useProjectsStore.setState({ selectedProjectId: 'proj-harbor' });
    handleShortcutEvent(key('n', { shiftKey: true }), true);
    expect(useUiStore.getState().newSession).toEqual({ projectId: 'proj-harbor' });
    expect(useUiStore.getState().switcher).toBeNull();

    handleShortcutEvent(key('n'), true);
    expect(useUiStore.getState().newWorkspaceOpen).toBe(true);
  });

  it('toggles terminal / right panel, focuses search, navigates to mission and settings', () => {
    const s = () => useUiStore.getState();
    const terminal = s().terminalOpen;
    handleShortcutEvent(key('j'), true);
    expect(s().terminalOpen).toBe(!terminal);

    useUiStore.setState({ windowWidth: 1440, rightPanelOpen: true });
    handleShortcutEvent(key('c', { shiftKey: true }), true);
    expect(s().rightPanelOpen).toBe(false);

    useUiStore.setState({ sidebarOpen: false });
    const before = s().searchFocusRequest;
    handleShortcutEvent(key('f'), true);
    expect(s().searchFocusRequest).toBe(before + 1);
    expect(s().sidebarOpen).toBe(true);

    handleShortcutEvent(key('o'), true);
    expect(parseHash(window.location.hash).route).toEqual({ name: 'mission' });
    handleShortcutEvent(key(','), true);
    expect(parseHash(window.location.hash).route).toEqual({ name: 'settings' });
  });

  it('switches session tabs with ⌘1…5 only inside a session', () => {
    expect(handleShortcutEvent(key('3'), true)).toBe(false);   // home: not handled, event passes through
    useUiStore.setState({ route: { name: 'session', conversationId: 'c1', tab: 'chat' } });
    const e = key('3');
    expect(handleShortcutEvent(e, true)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect(parseHash(window.location.hash).route).toEqual({ name: 'session', conversationId: 'c1', tab: 'git' });
  });

  it('lets registered handlers override defaults (LIFO, false falls through)', () => {
    const first = vi.fn(() => true);
    const second = vi.fn(() => false);
    const offFirst = registerShortcutHandler('terminal', first);
    const offSecond = registerShortcutHandler('terminal', second);
    const terminal = useUiStore.getState().terminalOpen;
    handleShortcutEvent(key('j'), true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().terminalOpen).toBe(terminal);   // default not run
    offFirst();
    offSecond();
    handleShortcutEvent(key('j'), true);
    expect(useUiStore.getState().terminalOpen).toBe(!terminal);
  });

  it('ignores repeats and already-handled events; the window listener runs in capture phase', () => {
    const palette = useUiStore.getState().paletteOpen;
    handleShortcutEvent(key('k', { repeat: true }), true);
    expect(useUiStore.getState().paletteOpen).toBe(palette);
    const handled = key('k');
    handled.preventDefault();
    expect(handleShortcutEvent(handled, true)).toBe(false);

    const uninstall = installGlobalShortcuts();
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    // jsdom's navigator is not a Mac: Ctrl or ⌘ both count as the modifier.
    input.dispatchEvent(key('k'));
    expect(useUiStore.getState().paletteOpen).toBe(true);
    uninstall();
    input.dispatchEvent(key('k'));
    expect(useUiStore.getState().paletteOpen).toBe(true);
    input.remove();
  });
});
