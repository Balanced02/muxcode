// @vitest-environment jsdom
// The ways to open a session in a window of its own from the main window (DESIGN §6.20, direction B, sample png/b-1): the row's menu
// (Open in New Window with its line of explanation; Show Window and Move Back to Main Window for a session that is out), ⌘-click, the
// palette, ⌘⇧O, and the title-bar button; the row saying where its session is ("In its own window" and its status, then "Back from its
// window" for a moment); and a session window's reduced palette. Against the mock backend, placeholder data.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandoffDraftCarry } from '@shared/sessionWindows';
import type { HandoffPreview } from '@shared/models';
import App from '../../../../src/renderer/src/App';
import { buildCommands, type PaletteCommand } from '../../../../src/renderer/src/components/palette/commands';
import { CommandPalette } from '../../../../src/renderer/src/components/palette/CommandPalette';
import { RETURN_PULSE_MS } from '../../../../src/renderer/src/components/sidebar/SessionRow';
import { Sidebar } from '../../../../src/renderer/src/components/sidebar/Sidebar';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { runMenuAction } from '../../../../src/renderer/src/lib/menuActions';
import { popOutBlocker } from '../../../../src/renderer/src/lib/sessionCarry';
import { handleShortcutEvent } from '../../../../src/renderer/src/lib/shortcuts';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useHandoffStore } from '../../../../src/renderer/src/state/handoffStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { seedStores, stubDom, tick } from '../home/fixtures';
import { resetSessionStore } from '../session/fixtures';

// App can mount a terminal dock: xterm measures the display through window.matchMedia, which jsdom lacks, and an open that lands after a
// test has ended rejects unhandled and fails the run. Stubbed for this file's lifetime (each jsdom file has its own window).
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const HERE = 'conv-routine-editor';   // idle, in the main window
const OUT = 'conv-availability';      // awaiting a permission, out in its own window

const row = (id: string) => document.querySelector<HTMLElement>(`[data-session-row="${id}"]`)!;

const handoff = (o: Partial<HandoffDraftCarry> = {}): HandoffDraftCarry => ({
  toAccountId: 'acc-claude', status: 'ready', mode: 'summary', modeTouched: true,
  included: { objective: true, conversation: true, files: false, working_tree: true, decisions: true, tasks: true },
  sections: { project: 'Harbor', objective: 'Fix the carer home layout', decisions: '', next: 'Run the snapshot tests' },
  sectionsEdited: true, generatedBy: 'local', generatedAt: 1, acknowledgeCrossOrg: false, contextOpen: false,
  preview: { fromAccountId: 'acc-claude-work', toAccountId: 'acc-claude', recommendedMode: 'summary', package: { items: [], sections: { project: '', objective: '', decisions: '', next: '' }, wordCount: 0, generatedBy: 'local', generatedAt: 0 } } as unknown as HandoffPreview,
  ...o,
});

/** The session's handoff is submitting: it cannot move to another window. */
function submitting(id: string): void {
  useHandoffStore.getState().restore(id, handoff());
  useHandoffStore.setState({ draft: { ...useHandoffStore.getState().draft!, submit: 'submitting' } });
}

const cmdShiftO = (target: EventTarget = document.body) => {
  const e = new KeyboardEvent('keydown', { key: 'O', code: 'KeyO', metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
  Object.defineProperty(e, 'target', { value: target });
  return e;
};

beforeAll(stubDom);
beforeEach(() => {
  window.localStorage.clear();
  setWindowModeForTests({ kind: 'main' });
  window.history.replaceState(null, '', '/#/home');
  seedStores();
  resetWindowsStoreForTests();
  useWindowsStore.getState().apply({ popped: [OUT], handover: [] });
  useHandoffStore.setState({ draft: null, modeRequests: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetSessionStore();
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

async function openRowMenu(id: string): Promise<HTMLElement> {
  fireEvent.contextMenu(row(id), { clientX: 100, clientY: 100 });
  return screen.findByRole('menu', { name: 'Session actions' });
}

describe('the row’s menu opens with the session’s window, each item with a line of explanation', () => {
  it('a session here: Open in New Window ⌘⇧O, "Chat, files, terminals and browser go with it", then a separator; it pops the session out', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    render(<Sidebar />);
    const menu = await openRowMenu(HERE);
    const items = within(menu).getAllByRole('menuitem');
    const first = items[0]!;
    expect(first.textContent).toContain('Open in New Window');
    expect(first.textContent).toContain('⌘⇧O');
    expect(first.querySelector('[data-menu-description]')!.textContent).toBe('Chat, files, terminals and browser go with it');
    expect(first.getAttribute('aria-describedby')).toBe(first.querySelector('[data-menu-description]')!.id);
    // The separator comes right after it, then the R1 items as before.
    expect(first.nextElementSibling?.getAttribute('role')).toBe('separator');
    expect(items.slice(1).map((el) => el.textContent?.replace(/F2|⌘⇧A/g, '').trim()))
      .toEqual(['Rename', 'Switch account…', 'Open in terminal', 'Copy resume command', 'Archive', 'Delete session and transcripts…']);
    fireEvent.click(first);
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut.mock.calls[0]![0]).toBe(HERE);
    expect(popOut.mock.calls[0]![1]?.carry).toBeTruthy();
  });

  it('a session that cannot move: the item is greyed and its line says why, and nothing is asked of main', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut');
    submitting(HERE);
    render(<Sidebar />);
    const first = within(await openRowMenu(HERE)).getAllByRole('menuitem')[0]!;
    expect(first.getAttribute('aria-disabled')).toBe('true');
    expect(first.querySelector('[data-menu-description]')!.textContent).toBe('Wait for the handoff to finish');
    fireEvent.click(first);
    await act(tick);
    expect(popOut).not.toHaveBeenCalled();
    // The preview mock (Electron on the mock backend) has no windows to open.
    expect(popOutBlocker(HERE, true)).toBe('Not available in the preview');
  });

  it('a session out: Show Window ("Switches to the desktop it’s on") and Move Back to Main Window ("Closes its window. Nothing is lost.")', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    const dock = vi.spyOn(api.windows, 'dock').mockResolvedValue({});
    const popOut = vi.spyOn(api.windows, 'popOut');
    render(<Sidebar />);
    let items = within(await openRowMenu(OUT)).getAllByRole('menuitem');
    expect(items.slice(0, 2).map((el) => [el.textContent?.replace(/\s+/g, ' ').trim(), el.querySelector('[data-menu-description]')?.textContent]))
      .toEqual([
        ['Show WindowSwitches to the desktop it’s on', 'Switches to the desktop it’s on'],
        ['Move Back to Main WindowCloses its window. Nothing is lost.', 'Closes its window. Nothing is lost.'],
      ]);
    expect(items[1]!.nextElementSibling?.getAttribute('role')).toBe('separator');
    expect(items.some((el) => el.textContent?.includes('Open in New Window'))).toBe(false);
    fireEvent.click(items[0]!);
    await act(tick);
    expect(focus).toHaveBeenCalledWith(OUT, undefined);
    items = within(await openRowMenu(OUT)).getAllByRole('menuitem');
    fireEvent.click(items[1]!);
    await act(tick);
    // From the main window: the window closes the guarded way and nothing comes forward (the owner is already here).
    expect(dock).toHaveBeenCalledWith(OUT);
    // Open in terminal opens the Terminal tab where it is: in its own window, never a second time here.
    items = within(await openRowMenu(OUT)).getAllByRole('menuitem');
    fireEvent.click(items.find((el) => el.textContent?.includes('Open in terminal'))!);
    await act(tick);
    expect(focus).toHaveBeenLastCalledWith(OUT, { hash: `#/s/${OUT}/terminal` });
    expect(useUiStore.getState().route).toEqual({ name: 'home' });
    expect(popOut).not.toHaveBeenCalled();
  });
});

describe('⌘-click and the row that says where its session is', () => {
  it('⌘-click on a session here opens it in a new window and leaves the route alone; a plain click opens it here', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    render(<Sidebar />);
    fireEvent.click(row(HERE), { metaKey: true });
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut.mock.calls[0]![0]).toBe(HERE);
    expect(window.location.hash).toBe('#/home');
    // ⌘ with another modifier is not "in a new window".
    fireEvent.click(row(HERE), { metaKey: true, shiftKey: true });
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    fireEvent.click(row(HERE));
    expect(window.location.hash).toBe(`#/s/${HERE}`);
    expect(popOut).toHaveBeenCalledTimes(1);
  });

  it('a session out: its row keeps its mark and says "In its own window" with its status; a click or ⌘-click shows its card, raising nothing', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut');
    const focus = vi.spyOn(api.windows, 'focus');
    render(<Sidebar />);
    const r = row(OUT);
    expect(r.dataset.popped).toBe('true');
    expect(r.querySelector('[data-mark]')!.getAttribute('data-mark')).toBe('awaiting');
    const where = within(r).getByTestId('session-row-where');
    expect(within(where).getByTestId('own-window-badge').textContent).toBe('In its own window');
    expect(where.textContent).toBe('In its own windowAwaiting you');
    expect(r.getAttribute('aria-label')).toContain('In its own window, Awaiting you');
    // A session here has one line.
    expect(within(row(HERE)).queryByTestId('session-row-where')).toBeNull();
    fireEvent.click(r, { metaKey: true });
    expect(window.location.hash).toBe(`#/s/${OUT}`);
    fireEvent.click(r);
    await act(tick);
    expect(popOut).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });

  it('a session back from its window says so for a moment, once, and a session never reads as back at boot', () => {
    vi.useFakeTimers();
    render(<Sidebar />);
    expect(row(HERE).dataset.back).toBeUndefined();
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [] }));
    const r = row(OUT);
    expect(r.dataset.back).toBe('true');
    expect(r.className).toContain('mux-return-pulse');
    expect(within(r).getByTestId('session-row-where').textContent).toBe('Back from its window');
    expect(r.getAttribute('aria-label')).toContain('Back from its window');
    act(() => vi.advanceTimersByTime(RETURN_PULSE_MS));
    expect(row(OUT).dataset.back).toBeUndefined();
    expect(within(row(OUT)).queryByTestId('session-row-where')).toBeNull();
    // Out again, then back again: it says so again.
    act(() => useWindowsStore.getState().apply({ popped: [OUT], handover: [] }));
    expect(row(OUT).dataset.popped).toBe('true');
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [] }));
    expect(row(OUT).dataset.back).toBe('true');
  });
});

describe('⌘⇧O and Session › Open in New Window in the main window', () => {
  it('opens the session on screen in a new window; on a popped session’s card it does nothing; the Files editor keeps it', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    const focus = vi.spyOn(api.windows, 'focus');
    const dock = vi.spyOn(api.windows, 'dock');
    useUiStore.setState({ route: { name: 'session', conversationId: HERE, tab: 'files' } });
    const editor = document.body.appendChild(document.createElement('div'));
    editor.className = 'monaco-editor';
    const inner = editor.appendChild(document.createElement('textarea'));
    expect(handleShortcutEvent(cmdShiftO(inner), true)).toBe(false);   // Go to Symbol
    editor.remove();
    expect(popOut).not.toHaveBeenCalled();

    expect(handleShortcutEvent(cmdShiftO(), true)).toBe(true);
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut.mock.calls[0]![0]).toBe(HERE);
    expect(popOut.mock.calls[0]![1]?.hash).toBe(`#/s/${HERE}/files`);   // it opens on the tab it was on
    runMenuAction('toggleSessionWindow');
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(2);

    // The card of a session out: no key raises or closes another window from here.
    useUiStore.setState({ route: { name: 'session', conversationId: OUT, tab: 'chat' } });
    handleShortcutEvent(cmdShiftO(), true);
    runMenuAction('toggleSessionWindow');
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(2);
    expect(focus).not.toHaveBeenCalled();
    expect(dock).not.toHaveBeenCalled();
  });
});

describe('the palette', () => {
  const find = (commands: PaletteCommand[], id: string) => commands.find((c) => c.id === id);
  const context = () => {
    const summary = useProjectsStore.getState().summaries.find((s) => s.conversation.id === HERE)!;
    const project = useProjectsStore.getState().projects.find((p) => p.id === summary.conversation.projectId);
    return {
      route: { name: 'session', conversationId: HERE, tab: 'chat' } as const, summary, project,
      projects: useProjectsStore.getState().projects, accounts: [], usage: {}, theme: 'dark' as const,
    };
  };

  it('main window: Session › Open in new window ⌘⇧O pops the session on screen out, greyed with the reason while it cannot', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    const open = find(buildCommands(context()), 'open-in-new-window')!;
    expect([open.section, open.label, open.shortcut, open.disabled]).toEqual(['session', 'Open in new window', '⌘⇧O', false]);
    await open.run();
    await act(tick);
    expect(popOut.mock.calls[0]![0]).toBe(HERE);
    const blocked = find(buildCommands({ ...context(), popOutBlocked: 'Wait for the handoff to finish' }), 'open-in-new-window')!;
    expect([blocked.disabled, blocked.meta]).toEqual([true, 'Wait for the handoff to finish']);
    // The palette on screen passes the reason itself.
    submitting(HERE);
    useUiStore.setState({ route: { name: 'session', conversationId: HERE, tab: 'chat' } });
    render(<TooltipProvider><CommandPalette open onOpenChange={() => {}} /></TooltipProvider>);
    const option = await screen.findByRole('option', { name: /Open in new window/ });
    expect(option.textContent).toContain('Wait for the handoff to finish');
    fireEvent.click(option);
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);   // listed, not runnable (like an effort level the model does not take)
  });

  it('a session window: its session, Move back and Show main window, theme and size, and a Go to group that opens pages in main; no projects', async () => {
    const showMain = vi.spyOn(api.windows, 'showMain').mockResolvedValue();
    const dock = vi.spyOn(api.windows, 'dock').mockResolvedValue({});
    const commands = buildCommands({ ...context(), sessionWindow: true });
    const ids = commands.map((c) => c.id);
    expect(ids).not.toContain('open-in-new-window');
    expect(commands.filter((c) => c.section === 'projects')).toEqual([]);
    for (const gone of ['add-account', 'rename-alias', 'default-account', 'new-project', 'add-project']) expect(ids).not.toContain(gone);
    expect(ids).toEqual(expect.arrayContaining(['switch-account', 'continue-other-account', 'new-session', 'show-git-changes', 'toggle-theme', 'zoom-in', 'zoom-out', 'zoom-reset']));
    const goTo = commands.filter((c) => c.section === 'goto');
    expect(goTo.map((c) => c.label)).toEqual(['Settings', 'MuxCode Mission Control', 'Accounts', 'Routines', 'Office']);
    await goTo[1]!.run();
    expect(showMain).toHaveBeenLastCalledWith({ hash: '#/mission' });
    await goTo[0]!.run();
    expect(showMain).toHaveBeenLastCalledWith({ hash: '#/settings' });
    const back = find(commands, 'move-back-to-main')!;
    expect([back.section, back.label, back.shortcut]).toEqual(['session', 'Move back to main window', '⌘⇧O']);
    await back.run();
    expect(dock).toHaveBeenCalledWith(HERE, { show: true });
    await find(commands, 'show-main-window')!.run();
    expect(showMain).toHaveBeenLastCalledWith({});
    // Its session gone (archived or deleted while out, so no longer in the session list): no Move back, nothing of it goes back.
    const gone = buildCommands({ ...context(), summary: undefined, sessionWindow: true }).map((c) => c.id);
    expect(gone).not.toContain('move-back-to-main');
    expect(gone).toContain('settings');
  });
});

describe('the title-bar pop-out button', () => {
  beforeAll(async () => {
    await Promise.all([useAppStore.getState().load(), useProjectsStore.getState().load()]);
  });

  it('on a session the main window holds: it opens the session in a new window; greyed with the reason while it cannot; never on a card', async () => {
    const loaded = useProjectsStore.getState();
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    window.history.replaceState(null, '', `/#/s/${HERE}`);
    useUiStore.setState({ route: { name: 'session', conversationId: HERE, tab: 'chat' }, windowWidth: 1440 });
    useProjectsStore.setState(loaded);
    render(<App />);
    const button = await screen.findByTestId('titlebar-pop-out');
    expect(button.getAttribute('aria-label')).toBe('Open in new window');
    expect(button.className).toContain('no-drag');
    fireEvent.click(button);
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut.mock.calls[0]![0]).toBe(HERE);

    act(() => submitting(HERE));
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Open in new window (Wait for the handoff to finish)');
    fireEvent.click(button);
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    cleanup();

    // A popped session's card has no pop-out button.
    useUiStore.setState({ route: { name: 'session', conversationId: OUT, tab: 'chat' } });
    render(<App />);
    await screen.findByTestId('popped-placeholder');
    expect(screen.queryByTestId('titlebar-pop-out')).toBeNull();
  });
});
