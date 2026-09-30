// @vitest-environment jsdom
// The one-time desktop tip (DESIGN §6.20, direction B, sample png/b-7): a session window says how to give it a desktop of its own — macOS
// Mission Control (⌃↑) or full screen — until the owner says Got it, in any session window; then never again, a new page included; Got it
// in one window hides it in the others; Esc inside it is Got it; it never takes the focus; it is not in the gone state or the main window.
// Against the mock backend, placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../../src/renderer/src/App';
import { DESKTOP_TIP_SEEN_KEY, desktopTipSeen } from '../../../../src/renderer/src/components/windows/DesktopTip';
import { SessionWindowShell } from '../../../../src/renderer/src/components/windows/SessionWindowShell';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { resetWindowsStoreForTests } from '../../../../src/renderer/src/state/windowsStore';
import { installDomShims, resetSessionStore } from '../session/fixtures';

const OWN = 'conv-carer-home';
const initialUi = useUiStore.getState();
const loaded = { projects: useProjectsStore.getState() };

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load()]);
  loaded.projects = useProjectsStore.getState();
});
beforeEach(() => {
  window.localStorage.removeItem(DESKTOP_TIP_SEEN_KEY);
  setWindowModeForTests({ kind: 'session', conversationId: OWN });
  window.history.replaceState(null, '', `/?popout=${OWN}#/s/${OWN}`);
  useUiStore.setState({ ...initialUi, route: { name: 'session', conversationId: OWN, tab: 'chat' }, query: {}, backStack: [], canGoBack: false, windowWidth: 1440 }, true);
  useProjectsStore.setState(loaded.projects, true);
  resetWindowsStoreForTests();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  useUiStore.getState().closeAllOverlays();
  window.localStorage.removeItem(DESKTOP_TIP_SEEN_KEY);
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

function renderShell() {
  return render(<TooltipProvider><SessionWindowShell conversationId={OWN} /></TooltipProvider>);
}
const tip = () => screen.queryByTestId('desktop-tip');

describe('the one-time desktop tip', () => {
  it('says how to give the window a desktop of its own, without taking the focus, until Got it; then never again', () => {
    const first = renderShell();
    const card = tip()!;
    expect(card).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Give this window a desktop of its own' })).toBe(card);
    expect(card.textContent).toContain(
      'To put this window on another desktop, open macOS Mission Control (⌃↑) and drag it there, or make it full screen for a desktop of its own.',
    );
    expect(card.textContent).toContain('⌃↑macOS Mission Control: drag this window onto a desktop, or onto +');
    expect(card.textContent).toContain('Green button › Enter Full Screen: a desktop of its own');
    expect(screen.getByTestId('desktop-tip-assign').textContent)
      .toBe('Leave the Dock icon’s Options › Assign To at None: “This Desktop” keeps every MuxCode window on one desktop.');
    // It never takes the focus: the owner may start typing into the session at once.
    expect(card.contains(document.activeElement)).toBe(false);

    // A window closed without Got it: the next one says it again (it has not been read).
    first.unmount();
    renderShell();
    expect(tip()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(tip()).toBeNull();
    expect(window.localStorage.getItem(DESKTOP_TIP_SEEN_KEY)).toBe('1');
    expect(desktopTipSeen()).toBe(true);

    // Every later session window, and every page after a relaunch (the key is kept), goes without it.
    cleanup();
    renderShell();
    expect(tip()).toBeNull();
  });

  it('Esc inside it is Got it; Esc anywhere else is not', () => {
    renderShell();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(tip()).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Got it' }), { key: 'Escape' });
    expect(tip()).toBeNull();
    expect(desktopTipSeen()).toBe(true);
  });

  it('goes at once when the owner says Got it in another session window', () => {
    renderShell();
    // Another key changing, or this one going to anything but seen, leaves it.
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'muxcode.pane.popout.sidebar', newValue: '300' })));
    expect(tip()).toBeTruthy();
    window.localStorage.setItem(DESKTOP_TIP_SEEN_KEY, '1');
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: DESKTOP_TIP_SEEN_KEY, newValue: '1' })));
    expect(tip()).toBeNull();
  });

  it('is on the handoff route too, and not once the session is gone', async () => {
    useUiStore.setState({ route: { name: 'handoff', conversationId: OWN, toAccountId: 'acc-claude-work' } });
    const { unmount } = renderShell();
    expect(tip()).toBeTruthy();
    unmount();

    useUiStore.setState({ route: { name: 'session', conversationId: OWN, tab: 'chat' } });
    renderShell();
    await waitFor(() => expect(useSessionStore.getState().sessions[OWN]?.status).toBe('ready'));
    expect(tip()).toBeTruthy();
    const c = useSessionStore.getState().sessions[OWN]!.conversation!;
    act(() => {
      useSessionStore.getState().applyConversation({ ...c, archived: true, archivedAt: 1 });
      useProjectsStore.getState().applyConversation({ ...c, archived: true, archivedAt: 1 });
    });
    expect(screen.getByText('This session was archived')).toBeTruthy();
    expect(tip()).toBeNull();
    // Gone is not Got it: a session window of another session still says it.
    expect(desktopTipSeen()).toBe(false);
  });

  it('never shows in the main window', async () => {
    setWindowModeForTests({ kind: 'main' });
    window.history.replaceState(null, '', `/#/s/${OWN}`);
    render(<App />);
    await screen.findByTestId('shell-sidebar');
    await screen.findByTestId('shell-main');
    expect(tip()).toBeNull();
  });
});
