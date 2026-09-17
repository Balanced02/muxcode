// @vitest-environment jsdom
// Native menu → renderer (lib/menuActions.ts) and the keydown registry skipping the combos the menu owns (lib/shortcuts.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MENU_ACCELERATORS, MENU_ACTIONS, type MenuAction, type MuxEvent } from '@shared/ipc';
import { api } from '../../../../src/renderer/src/lib/api';
import { connectMenuActions, MENU_SHORTCUT, runMenuAction } from '../../../../src/renderer/src/lib/menuActions';
import { parseHash } from '../../../../src/renderer/src/lib/router';
import {
  handleShortcutEvent, MENU_OWNED_SHORTCUTS, registerShortcutHandler, setNativeMenuShortcuts,
} from '../../../../src/renderer/src/lib/shortcuts';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';

const key = (k: string, o: Partial<KeyboardEventInit> = {}) =>
  new KeyboardEvent('keydown', { key: k, metaKey: true, bubbles: true, cancelable: true, ...o });
const initial = useUiStore.getState();

beforeEach(() => {
  window.history.replaceState(null, '', '/#/home');
  useUiStore.setState({ ...initial, route: { name: 'home' }, query: {} }, true);
});
afterEach(() => {
  setNativeMenuShortcuts(false);
  vi.restoreAllMocks();
});

describe('menu-owned shortcuts', () => {
  it('the registry skips exactly the combos the native menu has accelerators for', () => {
    const owned = new Set(Object.keys(MENU_ACCELERATORS).map((a) => MENU_SHORTCUT[a as MenuAction]).filter(Boolean));   // closeTab is the menu's own
    expect(owned).toEqual(MENU_OWNED_SHORTCUTS);
    expect(Object.keys(MENU_SHORTCUT).every((a) => (MENU_ACTIONS as readonly string[]).includes(a))).toBe(true);
  });

  it('with the native menu a menu-owned combo passes through once (the menu runs it); repeats are swallowed', () => {
    setNativeMenuShortcuts(true);
    const e = key('k');
    expect(handleShortcutEvent(e, true)).toBe(false);
    expect(e.defaultPrevented).toBe(false);
    expect(useUiStore.getState().paletteOpen).toBe(false);
    const repeat = key('k', { repeat: true });
    expect(handleShortcutEvent(repeat, true)).toBe(true);
    expect(repeat.defaultPrevented).toBe(true);
    // not owned by the menu: still handled by the registry
    useUiStore.setState({ route: { name: 'session', conversationId: 'c1', tab: 'chat' } });
    expect(handleShortcutEvent(key('3'), true)).toBe(true);

    setNativeMenuShortcuts(false);
    expect(handleShortcutEvent(key('k'), true)).toBe(true);
    expect(useUiStore.getState().paletteOpen).toBe(true);
  });
});

describe('runMenuAction', () => {
  it('runs shortcut actions through the same path (view overrides first)', () => {
    runMenuAction('commandPalette');
    expect(useUiStore.getState().paletteOpen).toBe(true);
    runMenuAction('settings');
    expect(parseHash(window.location.hash).route).toEqual({ name: 'settings' });

    const override = vi.fn(() => true);
    const off = registerShortcutHandler('terminal', override);
    const terminal = useUiStore.getState().terminalOpen;
    runMenuAction('toggleTerminal');
    expect(override).toHaveBeenCalledWith(undefined);
    expect(useUiStore.getState().terminalOpen).toBe(terminal);
    off();
    runMenuAction('toggleTerminal');
    expect(useUiStore.getState().terminalOpen).toBe(!terminal);
  });

  it('pauses while a sign-in is open', () => {
    useUiStore.setState({ signIn: {} });
    runMenuAction('commandPalette');
    runMenuAction('toggleSidebar');
    expect(useUiStore.getState().paletteOpen).toBe(false);
    expect(useUiStore.getState().sidebarOpen).toBe(true);
  });

  it('sidebar, theme, interrupt and rename act on the current view', async () => {
    runMenuAction('toggleSidebar');
    expect(useUiStore.getState().sidebarOpen).toBe(false);
    const toggleTheme = vi.spyOn(useAppStore.getState(), 'toggleTheme').mockResolvedValue(undefined);
    useAppStore.setState({ toggleTheme });
    runMenuAction('toggleTheme');
    expect(toggleTheme).toHaveBeenCalledTimes(1);

    const interrupt = vi.fn(async () => undefined);
    useSessionStore.setState({ interrupt });
    runMenuAction('interruptSession');                        // home: nothing to interrupt
    runMenuAction('renameSession');
    expect(interrupt).not.toHaveBeenCalled();
    expect(useUiStore.getState().renameRequest).toBeNull();
    useUiStore.setState({ route: { name: 'session', conversationId: 'conv-carer-home', tab: 'git' } });
    runMenuAction('interruptSession');
    runMenuAction('renameSession');
    expect(interrupt).toHaveBeenCalledWith('conv-carer-home');
    expect(useUiStore.getState().renameRequest).toEqual({ conversationId: 'conv-carer-home', seq: 1 });
  });

  it('Add project picks a folder and adds it', async () => {
    const pick = vi.spyOn(api.app, 'pickDirectory').mockResolvedValue(null);
    runMenuAction('addProject');
    await Promise.resolve();
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it('connectMenuActions only reacts to menu events', () => {
    let listener: ((e: MuxEvent) => void) | undefined;
    const off = connectMenuActions((cb) => {
      listener = cb;
      return () => { listener = undefined; };
    });
    listener!({ type: 'notice', level: 'info', message: 'hello' });
    expect(useUiStore.getState().paletteOpen).toBe(false);
    listener!({ type: 'menu', action: 'commandPalette' });
    expect(useUiStore.getState().paletteOpen).toBe(true);
    off();
    expect(listener).toBeUndefined();
  });
});
