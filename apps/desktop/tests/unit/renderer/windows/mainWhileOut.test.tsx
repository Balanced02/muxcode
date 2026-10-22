// @vitest-environment jsdom
// The main window while a session is out in its own window (DESIGN §6.20, direction B, sample png/b-4): it never shows that session a
// second time. Every route to it lands on its card (live status, [Show window], [Move back here]); nothing but the card's buttons raises
// the other window, so no row click, key, palette pick or Back switches desktop; ⌘1–7 do nothing on the card; Back skips the session; the
// palette, the account switcher's default and the menu's Interrupt / Rename never act on it. Against the mock backend, placeholder data.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxItem } from '@shared/inbox/model';
import type { PermissionRequest, SessionSummary } from '@shared/models';
import App from '../../../../src/renderer/src/App';
import { CommandPalette } from '../../../../src/renderer/src/components/palette/CommandPalette';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { poppedStatus } from '../../../../src/renderer/src/components/windows/PoppedPlaceholder';
import { api } from '../../../../src/renderer/src/lib/api';
import { goBack, routeUsable } from '../../../../src/renderer/src/lib/back';
import { runMenuAction } from '../../../../src/renderer/src/lib/menuActions';
import { readLocation, type Route } from '../../../../src/renderer/src/lib/router';
import { moveBackHere } from '../../../../src/renderer/src/lib/sessionWindows';
import { handleShortcutEvent } from '../../../../src/renderer/src/lib/shortcuts';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { liveConversationId, resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { installDomShims, resetSessionStore } from '../session/fixtures';

const OUT = 'conv-carer-home';
const OTHER = 'conv-routine-editor';
/** A Grok session asking to write a file, as GrokDriver raises it: no title (a title, when grok sends one, is the tool call's). */
const GROK_WRITE = {
  requestId: 'acp-1-1', toolName: 'Write', toolUseId: 'call-w', input: { file_path: '/Users/alex/Projects/harbor/a.txt', content: 'hello\n' },
  denyEndsTurn: true, createdAt: 0,
} as PermissionRequest;
const initialUi = useUiStore.getState();
const loaded = { projects: useProjectsStore.getState() };

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load()]);
  loaded.projects = useProjectsStore.getState();
});
beforeEach(() => {
  setWindowModeForTests({ kind: 'main' });
  window.history.replaceState(null, '', `/#/s/${OUT}`);
  useUiStore.setState({ ...initialUi, route: { name: 'session', conversationId: OUT, tab: 'chat' }, query: {}, backStack: [], canGoBack: false, windowWidth: 1440 }, true);
  useProjectsStore.setState(loaded.projects, true);
  resetWindowsStoreForTests();
  useWindowsStore.getState().apply({ popped: [OUT], handover: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  useUiStore.getState().closeAllOverlays();
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

/** Navigate like the app does: hash change -> setLocation (bootstrap is not running in unit tests). */
function go(route: Route): void {
  useUiStore.getState().navigate(route);
  useUiStore.getState().setLocation(readLocation());
}

const key = (k: string, code: string, o: Partial<KeyboardEventInit> = {}) =>
  new KeyboardEvent('keydown', { key: k, code, metaKey: true, bubbles: true, cancelable: true, ...o });

describe('the main window shows a popped session as its card', () => {
  it('mounts none of the session: no transcript, composer, terminal or right panel, only the card with its live status', async () => {
    render(<App />);
    const card = await screen.findByTestId('popped-placeholder');
    expect(card.getAttribute('data-conversation-id')).toBe(OUT);
    expect(screen.getByText('“Carer home layout pass” is in its own window')).toBeTruthy();
    expect(screen.getByText('Its chat, files, terminals and browser are there. Closing that window brings it back here.')).toBeTruthy();
    expect(screen.getByTestId('popped-status')).toBeTruthy();
    // The mock session is at its usage limit: the card says where to go on with it.
    expect(screen.getByTestId('popped-hint').textContent).toBe('Continue it in its window');
    expect(screen.getByTestId('shell-sidebar')).toBeTruthy();
    expect(screen.queryByTestId('shell-right')).toBeNull();
    expect(screen.queryByRole('textbox', { name: /message/i })).toBeNull();
    expect(screen.queryByTestId('terminal-dock')).toBeNull();
    expect(screen.queryByTestId('terminal-tab')).toBeNull();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    // Its handoff route too: the handoff is in its window.
    act(() => go({ name: 'handoff', conversationId: OUT, toAccountId: 'acc-claude-work' }));
    expect(screen.getByTestId('popped-placeholder')).toBeTruthy();
    expect(screen.queryByText(/Continue this session with/)).toBeNull();
  });

  it("a popped Grok session's status line carries the Grok mark, a Claude one the asterisk (DESIGN §6.22)", async () => {
    render(<App />);
    const status = await screen.findByTestId('popped-status');
    expect(status.querySelector('[data-provider-mark]')).toBeNull();   // Claude: ClaudeMark, as before
    const before = useProjectsStore.getState().summaries;
    act(() => useProjectsStore.setState({
      summaries: before.map((x) => (x.conversation.id === OUT && x.live ? { ...x, live: { ...x.live, provider: 'grok' as const } } : x)),
    }));
    await waitFor(() => expect(screen.getByTestId('popped-status').querySelector('[data-provider-mark="grok"]')?.textContent).toBe('G'));
  });

  it('a popped Grok session waiting on a Write asks "Allow Grok to use Write?", with or without the tool call’s own title (DESIGN §6.22)', async () => {
    const before = useProjectsStore.getState().summaries;
    const waitOn = (request: PermissionRequest) => useProjectsStore.setState({
      summaries: before.map((x) => (x.conversation.id === OUT && x.live
        ? { ...x, live: { ...x.live, provider: 'grok' as const, phase: 'requires_action' as const, pendingPermissions: [request] } }
        : x)),
    });
    // Real grok titles its tool call "Write `<path>`" (TF 10.5), and GrokDriver copies that onto the request.
    act(() => waitOn({ ...GROK_WRITE, title: 'Write `/Users/alex/Projects/harbor/a.txt`' }));
    render(<App />);
    const status = await screen.findByTestId('popped-status');
    expect(status.getAttribute('data-tone')).toBe('warning');
    expect(status.querySelector('[data-provider-mark="grok"]')).toBeTruthy();
    expect(status.textContent).toContain('Allow Grok to use Write?');
    expect(status.textContent).not.toContain('Write `');
    act(() => waitOn(GROK_WRITE));
    await waitFor(() => expect(screen.getByTestId('popped-status').textContent).toContain('Allow Grok to use Write?'));
    expect(screen.getByTestId('popped-status').textContent).not.toContain('Claude');
  });

  it('shows the live session again the moment it comes back', async () => {
    render(<App />);
    await screen.findByTestId('popped-placeholder');
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [] }));
    await waitFor(() => expect(screen.queryByTestId('popped-placeholder')).toBeNull());
    expect(screen.getByTestId('shell-right')).toBeTruthy();
  });

  it('mounts nothing of a session until main has said which sessions are out', async () => {
    resetWindowsStoreForTests();
    useWindowsStore.setState({ status: 'loading' });
    render(<App />);
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    expect(screen.queryByTestId('shell-right')).toBeNull();
    act(() => useWindowsStore.getState().apply({ popped: [OUT], handover: [] }));
    expect(await screen.findByTestId('popped-placeholder')).toBeTruthy();
  });

  it('[Show window] raises the window that holds it, [Move back here] closes that window; nothing else raises it', async () => {
    const focus = vi.spyOn(api.windows, 'focus');
    const dock = vi.spyOn(api.windows, 'dock');
    render(<App />);
    await screen.findByTestId('popped-placeholder');
    // Arriving at the card by any route never raises the other window (owner decision 3: a row click shows the card).
    act(() => go({ name: 'home' }));
    act(() => go({ name: 'session', conversationId: OUT, tab: 'files' }));
    act(() => go({ name: 'mission' }));
    act(() => go({ name: 'session', conversationId: OUT, tab: 'chat' }));
    expect(screen.getByTestId('popped-placeholder')).toBeTruthy();
    expect(focus).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('popped-show-window'));
    expect(focus).toHaveBeenCalledWith(OUT, undefined);
    fireEvent.click(screen.getByTestId('popped-move-back'));
    expect(dock).toHaveBeenCalledWith(OUT);
  });

  it('its title bar names nothing while the card shows (the session lives in another window), and names it again once it is back', async () => {
    render(<App />);
    await screen.findByTestId('popped-placeholder');
    expect(screen.getByTestId('titlebar-center').textContent).toBe('');
    expect(screen.queryByTestId('titlebar-session')).toBeNull();
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [] }));
    const title = loaded.projects.summaries.find((x) => x.conversation.id === OUT)!.conversation.title;
    expect((await screen.findByTestId('titlebar-session')).textContent).toContain(title);
  });

  it('[Move back here] that its window refuses (unsaved edits there) says so here, with Show window, until the session is back', async () => {
    const dock = vi.spyOn(api.windows, 'dock').mockResolvedValue({ refused: true });
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    useAppStore.setState({ notices: [] });
    render(<App />);
    await screen.findByTestId('popped-placeholder');
    await act(async () => void fireEvent.click(screen.getByTestId('popped-move-back')));
    expect(dock).toHaveBeenCalledWith(OUT);
    const title = loaded.projects.summaries.find((x) => x.conversation.id === OUT)!.conversation.title;
    const notice = useAppStore.getState().notices.at(-1)!;
    expect(notice).toMatchObject({ level: 'info', message: `“${title}” has unsaved edits in its window` });
    expect(notice.action?.label).toBe('Show window');
    notice.action!.run();                   // an act of the owner: raising that window may switch desktop
    expect(focus).toHaveBeenCalledWith(OUT, undefined);
    // Answered there (Save All): the session is back, and the notice goes.
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [] }));
    expect(useAppStore.getState().notices.find((n) => n.id === notice.id)).toBeUndefined();
    // A window that closes says nothing.
    act(() => useWindowsStore.getState().apply({ popped: [OUT], handover: [] }));
    dock.mockResolvedValue({});
    const before = useAppStore.getState().notices.length;
    await act(async () => void fireEvent.click(await screen.findByTestId('popped-move-back')));
    expect(useAppStore.getState().notices).toHaveLength(before);
  });

  it('a popped session archived or deleted while out (its window kept for unsaved edits): the card offers Show window only, and no return', async () => {
    const dock = vi.spyOn(api.windows, 'dock').mockResolvedValue({ refused: true });
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    useAppStore.setState({ notices: [] });
    const title = loaded.projects.summaries.find((x) => x.conversation.id === OUT)!.conversation.title;
    render(<App />);
    await screen.findByTestId('popped-placeholder');
    expect(screen.getByTestId('popped-move-back')).toBeTruthy();
    // Archived from a phone: main's list drops it, its window stays (popped) for its unsaved edits, and main's route is untouched.
    act(() => useProjectsStore.setState({ summaries: useProjectsStore.getState().summaries.filter((s) => s.conversation.id !== OUT) }));
    const card = screen.getByTestId('popped-placeholder');
    expect(card.getAttribute('data-gone')).toBe('true');
    expect(screen.getByText('This session is no longer open in MuxCode')).toBeTruthy();
    expect(screen.getByTestId('popped-lede').textContent).toBe(
      'It was archived or deleted while it was out. Its window stays open for its unsaved edits, and nothing of it comes back here. Archived sessions are in Settings › Storage.');
    expect(screen.queryByText(/brings it back here/)).toBeNull();
    expect(screen.queryByTestId('popped-move-back')).toBeNull();
    expect(screen.queryByTestId('popped-status')).toBeNull();
    fireEvent.click(screen.getByTestId('popped-show-window'));
    expect(focus).toHaveBeenCalledWith(OUT, undefined);
    // Its name, when this window had loaded the session.
    act(() => useSessionStore.setState({ sessions: { [OUT]: { status: 'ready', conversation: { id: OUT, title, archived: true } } as never } }));
    expect(screen.getByText(`“${title}” is no longer open in MuxCode`)).toBeTruthy();
    // A Move back asked for anyway (a row's menu opened just before) promises nothing here.
    await act(async () => moveBackHere(OUT));
    expect(dock).toHaveBeenCalledWith(OUT);
    expect(useAppStore.getState().notices).toEqual([]);
  });

  it('⌘1–7 do nothing on the card: the hash stays, and no window is raised', async () => {
    const focus = vi.spyOn(api.windows, 'focus');
    render(<App />);
    await screen.findByTestId('popped-placeholder');
    const before = window.location.hash;
    for (const [k, code] of [['2', 'Digit2'], ['3', 'Digit3'], ['5', 'Digit5'], ['7', 'Digit7']] as const) {
      act(() => void handleShortcutEvent(key(k, code), true));
    }
    useUiStore.getState().setSessionTab('git');
    expect(window.location.hash).toBe(before);
    expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: OUT, tab: 'chat' });
    expect(focus).not.toHaveBeenCalled();
    // A session main holds still switches tabs.
    act(() => go({ name: 'session', conversationId: OTHER, tab: 'chat' }));
    useUiStore.getState().setSessionTab('git');
    expect(readLocation().route).toEqual({ name: 'session', conversationId: OTHER, tab: 'git' });
  });
});

describe('nothing in the main window acts on a popped session', () => {
  it('liveConversationId is the route session only when this window holds it', () => {
    expect(liveConversationId({ name: 'session', conversationId: OUT, tab: 'chat' })).toBeUndefined();
    expect(liveConversationId({ name: 'handoff', conversationId: OUT, toAccountId: 'acc-claude' })).toBeUndefined();
    expect(liveConversationId({ name: 'session', conversationId: OTHER, tab: 'chat' })).toBe(OTHER);
  });

  it('the account switcher opens without it, and Interrupt and Rename leave it alone', () => {
    const interrupt = vi.spyOn(api.conversations, 'interrupt');
    useUiStore.getState().openSwitcher();
    expect(useUiStore.getState().switcher).toEqual({ conversationId: undefined });
    useUiStore.getState().closeSwitcher();
    runMenuAction('interruptSession');
    runMenuAction('renameSession');
    expect(interrupt).not.toHaveBeenCalled();
    expect(useUiStore.getState().renameRequest).toBeNull();
    // A session main holds: both act.
    useUiStore.setState({ route: { name: 'session', conversationId: OTHER, tab: 'chat' } });
    useUiStore.getState().openSwitcher();
    expect(useUiStore.getState().switcher).toEqual({ conversationId: OTHER });
    runMenuAction('renameSession');
    expect(useUiStore.getState().renameRequest?.conversationId).toBe(OTHER);
  });

  it('the palette offers none of its session commands', async () => {
    const r = render(<TooltipProvider><CommandPalette open onOpenChange={() => {}} /></TooltipProvider>);
    await screen.findByRole('dialog');
    expect(screen.queryByText('Summarise this session for handoff')).toBeNull();
    expect(screen.queryByText('Open terminal')).toBeNull();
    r.unmount();
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [] }));
    render(<TooltipProvider><CommandPalette open onOpenChange={() => {}} /></TooltipProvider>);
    expect(await screen.findByText('Summarise this session for handoff')).toBeTruthy();
  });

  it('Back and ⌘[ skip it', () => {
    expect(routeUsable({ name: 'session', conversationId: OUT, tab: 'chat' })).toBe(false);
    expect(routeUsable({ name: 'session', conversationId: OTHER, tab: 'chat' })).toBe(true);
    go({ name: 'session', conversationId: OTHER, tab: 'chat' });
    useUiStore.setState({ backStack: [{ name: 'mission' }, { name: 'session', conversationId: OUT, tab: 'chat' }] });
    goBack();
    useUiStore.getState().setLocation(readLocation());
    expect(useUiStore.getState().route).toEqual({ name: 'mission' });
  });
});

describe('the card says what the session is doing', () => {
  const now = 10 * 60_000;
  const summary = { conversation: { id: OUT, cwd: '/Users/alex/Projects/harbor', title: 'Fix flaky login test', updatedAt: 0 } } as unknown as SessionSummary;
  const request = {
    requestId: 'r', toolName: 'Bash', toolUseId: 't', input: { command: 'npx playwright test tests/login.spec.ts --repeat-each 50' }, createdAt: 0,
  } as PermissionRequest;
  const item = (o: Partial<InboxItem>): InboxItem => ({ conversationId: OUT, section: 'needs', kind: 'permission', summary, waiting: 1, ...o });

  it('waiting on the owner: the label, what it waits for, and "Answer it in its window"', () => {
    expect(poppedStatus(item({ request, since: now - 2 * 60_000 }), now)).toEqual({
      label: 'Awaiting you · permission', tone: 'warning', time: '2m', needsYou: true, hint: 'Answer it in its window',
      headline: 'Allow Claude to use Bash?', detail: 'npx playwright test tests/login.spec.ts --repeat-each 50',
    });
    expect(poppedStatus(item({ kind: 'plan' }), now)).toMatchObject({ label: 'Awaiting you · plan', headline: 'Claude has a plan ready', needsYou: true });
    expect(poppedStatus(item({ kind: 'error', errorText: 'API Error: 500' }), now)).toMatchObject({
      label: 'Stopped with an error', tone: 'error', detail: 'API Error: 500', hint: 'Reply in its window',
    });
    expect(poppedStatus(item({ kind: 'limit' }), now)).toMatchObject({ label: 'Hit a usage limit', hint: 'Continue it in its window' });
  });

  it('on a Grok session it names Grok: "Allow Grok to use Write?" whatever the tool call’s own title, and Grok’s plan or question (DESIGN §6.22)', () => {
    const titled = { ...GROK_WRITE, title: 'Write `/Users/alex/Projects/harbor/a.txt`' };
    expect(poppedStatus(item({ request: titled }), now, 'grok')).toMatchObject({ headline: 'Allow Grok to use Write?', detail: 'a.txt' });
    expect(poppedStatus(item({ request: GROK_WRITE }), now, 'grok')).toMatchObject({ headline: 'Allow Grok to use Write?', detail: 'a.txt' });
    expect(poppedStatus(item({ request: { ...GROK_WRITE, fromSubagent: true } }), now, 'grok').headline).toBe('Allow Grok\'s subagent to use Write?');
    expect(poppedStatus(item({}), now, 'grok').headline).toBe('Grok asks for permission');
    expect(poppedStatus(item({ kind: 'plan' }), now, 'grok').headline).toBe('Grok has a plan ready');
    expect(poppedStatus(item({ kind: 'question' }), now, 'grok').headline).toBe('Grok asked a question');
    // A Claude card keeps the CLI's own title (the default provider).
    expect(poppedStatus(item({ request: { ...request, title: 'Overwrite the generated migration?' } }), now).headline).toBe('Overwrite the generated migration?');
    expect(poppedStatus(item({ kind: 'question' }), now).headline).toBe('Claude asked a question');
  });

  it('working, or idle: no "Answer it"', () => {
    expect(poppedStatus(item({ section: 'running', kind: 'running' }), now)).toMatchObject({ label: 'Working', tone: 'success', needsYou: false });
    expect(poppedStatus(item({ section: 'idle', kind: 'idle' }), now)).toMatchObject({ label: 'Idle', tone: 'muted', needsYou: false, headline: undefined });
  });
});

describe('the one door to the hash', () => {
  it('nothing in the renderer writes location.hash but lib/router.ts (so the route gate cannot be bypassed)', () => {
    const root = join(__dirname, '../../../../src/renderer/src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name)) files.push(p);
      }
    };
    walk(root);
    const writers = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      return /location\.hash\s*=(?!=)|location\.(assign|replace)\(|history\.(pushState|replaceState)\(|location\.href\s*=(?!=)/.test(src);
    }).map((f) => relative(root, f));
    expect(writers).toEqual(['lib/router.ts']);
  });
});
