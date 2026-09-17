// @vitest-environment jsdom
// Keyboard routing with the real xterm.js: keys typed into a terminal reach the pty and never the window-level handlers that
// other views install (permission card Enter/Esc, diff drawer Esc), while ⌘-combos stay global shortcuts and are not typed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { api } from '../../../../src/renderer/src/lib/api';
import { installGlobalShortcuts } from '../../../../src/renderer/src/lib/shortcuts';
import { mountTerminal, type MountedTerminal } from '../../../../src/renderer/src/components/terminal/xtermScreens';
import { resetTerminalStoreForTests, useTerminalStore } from '../../../../src/renderer/src/state/terminalStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';

const CONV = 'conv-carer-home';

let uninstall: () => void;
let host: HTMLDivElement;
let mounted: MountedTerminal;
let key: string;
let platform: PropertyDescriptor | undefined;
let stubbedMatchMedia = false;

beforeEach(async () => {
  resetTerminalStoreForTests();
  // xterm's canvas measurements are unavailable in jsdom; the DOM renderer copes with a null context.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    stubbedMatchMedia = true;
  }
  platform = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), 'platform');
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
  vi.spyOn(api.terminal, 'open').mockResolvedValue({ terminalId: 'pty-keys' });
  vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
  vi.spyOn(api.terminal, 'resize').mockResolvedValue(undefined);
  useUiStore.setState({ paletteOpen: false, terminalOpen: true, route: { name: 'session', conversationId: CONV, tab: 'chat' } });
  uninstall = installGlobalShortcuts();
  key = await useTerminalStore.getState().open(CONV);
  host = document.body.appendChild(document.createElement('div'));
  mounted = mountTerminal(key, host);
});

afterEach(async () => {
  uninstall?.();
  mounted?.detach();
  if (key) await useTerminalStore.getState().close(key);   // disposes the xterm
  host?.remove();
  if (stubbedMatchMedia) {
    delete (window as { matchMedia?: unknown }).matchMedia;
    stubbedMatchMedia = false;
  }
  delete (navigator as { platform?: string }).platform;
  if (platform) Object.defineProperty(Object.getPrototypeOf(navigator), 'platform', platform);
  useUiStore.setState({ paletteOpen: false, terminalOpen: true, route: { name: 'home' } });
  vi.restoreAllMocks();
  resetTerminalStoreForTests();
});

function press(target: Element, init: KeyboardEventInit & { keyCode?: number }): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  if (init.keyCode !== undefined) Object.defineProperty(e, 'keyCode', { value: init.keyCode });
  target.dispatchEvent(e);
  return e;
}

describe('terminal keyboard routing (real xterm)', () => {
  it('plain keys, Enter, Esc, arrows and Ctrl-combos go to the pty and stop there', () => {
    const textarea = host.querySelector('textarea.xterm-helper-textarea')!;
    expect(textarea).toBeTruthy();
    const write = vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
    const windowBubble = vi.fn();   // what PermissionPrompt (Enter = allow) and DiffDrawer (Esc = close) listen to
    window.addEventListener('keydown', windowBubble);
    try {
      press(textarea, { key: 'l', code: 'KeyL', keyCode: 76 });
      press(textarea, { key: 'Enter', code: 'Enter', keyCode: 13 });
      press(textarea, { key: 'Escape', code: 'Escape', keyCode: 27 });
      press(textarea, { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 });
      press(textarea, { key: 'c', code: 'KeyC', keyCode: 67, ctrlKey: true });
      press(textarea, { key: 'k', code: 'KeyK', keyCode: 75, ctrlKey: true });   // Ctrl+K is the shell's kill-line, not ⌘K
    } finally {
      window.removeEventListener('keydown', windowBubble);
    }
    expect(write.mock.calls.map((c) => c[1])).toEqual(['l', '\r', '\x1b', '\x1b[A', '\x03', '\x0b']);
    expect(write.mock.calls.every((c) => c[0] === 'pty-keys')).toBe(true);
    expect(windowBubble).not.toHaveBeenCalled();
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });

  it('⌘-combos stay global shortcuts while the terminal has focus and are not typed into it', () => {
    const textarea = host.querySelector('textarea.xterm-helper-textarea')!;
    const write = vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
    useUiStore.setState({ windowWidth: 1440, rightPanelOpen: true });   // panel visible: ⌘J toggles the dock (hidden: it reveals the panel)
    const k = press(textarea, { key: 'k', code: 'KeyK', keyCode: 75, metaKey: true });
    expect(k.defaultPrevented).toBe(true);
    expect(useUiStore.getState().paletteOpen).toBe(true);
    const j = press(textarea, { key: 'j', code: 'KeyJ', keyCode: 74, metaKey: true });
    expect(j.defaultPrevented).toBe(true);
    expect(useUiStore.getState().terminalOpen).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('input after the process exited is dropped, not queued', () => {
    const textarea = host.querySelector('textarea.xterm-helper-textarea')!;
    const write = vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
    useTerminalStore.getState().applyEvent({ type: 'terminal.exit', terminalId: 'pty-keys', exitCode: 0 });
    press(textarea, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(write).not.toHaveBeenCalled();
  });
});
