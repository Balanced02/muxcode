// @vitest-environment jsdom
// The main window while a project is out in a window of its own (DESIGN §6.21 "The main window while it is out", "A session out of a
// project window", "The menus"; ARCHITECTURE §6.2 "Project windows in the renderer"): an out project's session rows offer Show in Project
// Window instead of Open in New Window, and their Open in terminal raises the project window there; ⌘-click on such a row shows its card
// and never pops the session out; the group's header action shows the project's window; the project's card counts its sessions and lists
// up to three that need the owner ("and N more" past three), each row raising the window at that session; a popped session whose project
// is out goes back to the project's window (its card and its row menu say so, with no Move back here); and the "N need you" pill, the
// Inbox's row and its detail say "Project window" / "In its project’s window" for a session a project window holds. Against the mock
// backend, placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInbox, rowLine, rowTime, type InboxItem } from '@shared/inbox/model';
import type { PermissionRequest, SessionSummary } from '@shared/models';
import App from '../../../../src/renderer/src/App';
import { DetailHeader } from '../../../../src/renderer/src/components/mission/inbox/DetailHeader';
import { InboxRow } from '../../../../src/renderer/src/components/mission/inbox/InboxRow';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { NeedYouPill } from '../../../../src/renderer/src/components/windows/NeedYouPill';
import { api } from '../../../../src/renderer/src/lib/api';
import { readLocation, type Route } from '../../../../src/renderer/src/lib/router';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { installDomShims, resetSessionStore } from '../session/fixtures';

const HARBOR = 'proj-harbor';
const TEMPO = 'proj-tempo';
const CARER = 'conv-carer-home';              // Harbor, at a usage limit
const ROUTINE_EDITOR = 'conv-routine-editor'; // Harbor, idle
const AVAILABILITY = 'conv-availability';     // Harbor, awaiting a permission
const REPEAT = 'conv-repeat-rules';           // Tempo
const initialUi = useUiStore.getState();
const loaded = { projects: useProjectsStore.getState() };

// App can mount a terminal dock: xterm measures the display through window.matchMedia, which jsdom lacks.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load()]);
  loaded.projects = useProjectsStore.getState();
});
beforeEach(() => {
  setWindowModeForTests({ kind: 'main' });
  window.history.replaceState(null, '', `/#/s/${CARER}`);
  useUiStore.setState({ ...initialUi, route: { name: 'session', conversationId: CARER, tab: 'chat' }, query: {}, backStack: [], canGoBack: false, windowWidth: 1440 }, true);
  useProjectsStore.setState(loaded.projects, true);
  resetWindowsStoreForTests();
  useWindowsStore.setState({ tookOver: true });
  useWindowsStore.getState().apply({ popped: [], handover: [], projects: [HARBOR] });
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

function go(route: Route): void {
  useUiStore.getState().navigate(route);
  useUiStore.getState().setLocation(readLocation());
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-session-row="${id}"]`)!;
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

async function openRowMenu(id: string): Promise<HTMLElement> {
  fireEvent.contextMenu(row(id), { clientX: 100, clientY: 100 });
  return screen.findByRole('menu', { name: 'Session actions' });
}

/** A Harbor session awaiting a permission, as the availability session is, under another id and title. */
function needingHarborSession(id: string, title: string): SessionSummary {
  const base = loaded.projects.summaries.find((s) => s.conversation.id === AVAILABILITY)!;
  return { ...base, conversation: { ...base.conversation, id, title }, ...(base.live ? { live: { ...base.live, conversationId: id } } : {}) };
}

/** The Inbox item for a session, as Mission Control builds it from the loaded stores. */
function inboxItem(id: string): InboxItem {
  const model = buildInbox({
    summaries: useProjectsStore.getState().summaries, liveOverrides: {}, usage: useUsageStore.getState().states,
    accounts: useAccountsStore.getState().accounts, dismissedErrors: new Set(), now: Date.now(),
  });
  return model.byId.get(id)!;
}

describe('an out project’s session rows in the main window', () => {
  it('their menu offers Show in Project Window ("Its project is in a window of its own") in place of Open in New Window, and raises it there', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    const popOut = vi.spyOn(api.windows, 'popOut');
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    const items = within(await openRowMenu(ROUTINE_EDITOR)).getAllByRole('menuitem');
    const first = items[0]!;
    expect(first.textContent).toContain('Show in Project Window');
    expect(first.querySelector('[data-menu-description]')!.textContent).toBe('Its project is in a window of its own');
    expect(first.nextElementSibling?.getAttribute('role')).toBe('separator');
    expect(items.some((el) => el.textContent?.includes('Open in New Window'))).toBe(false);
    fireEvent.click(first);
    await act(tick);
    expect(focus).toHaveBeenCalledWith(ROUTINE_EDITOR, undefined);
    expect(popOut).not.toHaveBeenCalled();
  });

  it('their Open in terminal raises the project window at the session’s Terminal tab, never opening it here', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    const items = within(await openRowMenu(ROUTINE_EDITOR)).getAllByRole('menuitem');
    fireEvent.click(items.find((el) => el.textContent?.includes('Open in terminal'))!);
    await act(tick);
    expect(focus).toHaveBeenLastCalledWith(ROUTINE_EDITOR, { hash: `#/s/${ROUTINE_EDITOR}/terminal` });
    expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: CARER, tab: 'chat' });
    expect(window.location.hash).toBe(`#/s/${CARER}`);
  });

  it('a row of a project the main window holds still offers Open in New Window', async () => {
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    const first = within(await openRowMenu(REPEAT)).getAllByRole('menuitem')[0]!;
    expect(first.textContent).toContain('Open in New Window');
    expect(first.textContent).not.toContain('Show in Project Window');
  });

  it('⌘-click on an out project’s row shows its card and never pops the session out', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: false });
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    fireEvent.click(row(ROUTINE_EDITOR), { metaKey: true });
    await act(tick);
    expect(popOut).not.toHaveBeenCalled();
    expect(window.location.hash).toBe(`#/s/${ROUTINE_EDITOR}`);
    act(() => useUiStore.getState().setLocation(readLocation()));
    await waitFor(() => expect(screen.getByTestId('project-out-placeholder').getAttribute('data-conversation-id')).toBe(ROUTINE_EDITOR));
    // A row of a project held here: ⌘-click is "in a new window".
    fireEvent.click(row(REPEAT), { metaKey: true });
    await act(tick);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut.mock.calls[0]![0]).toBe(REPEAT);
  });
});

describe('an out project’s group header', () => {
  it('its action is Show Harbor’s window, in place of +, and it raises the project window', async () => {
    const focusProject = vi.spyOn(api.windows, 'focusProject').mockResolvedValue(true);
    render(<App />);
    await screen.findByTestId('project-out-placeholder');
    const group = document.querySelector<HTMLElement>(`[data-project-group="${HARBOR}"]`)!;
    expect(within(group).queryByRole('button', { name: 'New session in Harbor' })).toBeNull();
    fireEvent.click(within(group).getByRole('button', { name: 'Show Harbor’s window' }));
    expect(focusProject).toHaveBeenCalledWith(HARBOR, undefined);
    // Another project keeps its +.
    const tempo = document.querySelector<HTMLElement>(`[data-project-group="${TEMPO}"]`)!;
    expect(within(tempo).getByRole('button', { name: 'New session in Tempo' })).toBeTruthy();
    expect(within(tempo).queryByRole('button', { name: 'Show Tempo’s window' })).toBeNull();
  });
});

describe('the out project’s card on its page', () => {
  it('counts its sessions and those that need you, listing each that does', async () => {
    render(<App />);
    act(() => go({ name: 'workspace', projectId: HARBOR }));
    const status = await screen.findByTestId('project-out-status');
    // Harbor: four sessions (its routine's run is not one of them); the limited one and the one awaiting a permission need you.
    expect(status.textContent).toContain('4 sessions · 2 need you');
    const needs = within(status).getAllByTestId('project-out-need');
    expect(needs).toHaveLength(2);
    expect(needs.map((n) => n.textContent)).toEqual(expect.arrayContaining([
      expect.stringContaining('Availability sync fix'), expect.stringContaining('Carer home layout pass'),
    ]));
    expect(within(status).queryByText(/and \d+ more/)).toBeNull();
  });

  it('lists at most three that need you, says "and N more" past three, and a row raises the window at that session', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    useProjectsStore.setState({
      summaries: [
        ...loaded.projects.summaries,
        needingHarborSession('conv-berth-pricing', 'Berth pricing table'),
        needingHarborSession('conv-tide-tables', 'Tide tables'),
        needingHarborSession('conv-crew-roster', 'Crew roster export'),
      ],
    });
    render(<App />);
    act(() => go({ name: 'workspace', projectId: HARBOR }));
    const status = await screen.findByTestId('project-out-status');
    expect(status.textContent).toContain('7 sessions · 5 need you');
    const needs = within(status).getAllByTestId('project-out-need');
    expect(needs).toHaveLength(3);
    expect(within(status).getByText('and 2 more')).toBeTruthy();
    const listed = needs.map((n) => n.textContent ?? '');
    const picked = useProjectsStore.getState().summaries.find((s) => listed[0]!.startsWith(s.conversation.title))!.conversation.id;
    fireEvent.click(needs[0]!);
    expect(focus).toHaveBeenCalledWith(picked, { hash: `#/s/${picked}` });
  });
});

describe('the out project’s card for one of its sessions', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', `/#/s/${AVAILABILITY}`);
    useUiStore.setState({ route: { name: 'session', conversationId: AVAILABILITY, tab: 'chat' } });
  });

  it('a Grok session waiting on a Write asks "Allow Grok to use Write?" under the Grok mark, with or without the tool call’s own title (DESIGN §6.22)', async () => {
    const write = {
      requestId: 'acp-1-1', toolName: 'Write', toolUseId: 'call-w', input: { file_path: '/Users/alex/Projects/harbor/a.txt', content: 'hello\n' },
      denyEndsTurn: true, createdAt: 0,
    } as PermissionRequest;
    const waitOn = (request: PermissionRequest) => useProjectsStore.setState({
      summaries: loaded.projects.summaries.map((x) => (x.conversation.id === AVAILABILITY && x.live
        ? { ...x, live: { ...x.live, provider: 'grok' as const, pendingPermissions: [request] } }
        : x)),
    });
    render(<App />);
    // A Claude session's card keeps the CLI's own title, under Claude's mark.
    const card = await screen.findByTestId('project-out-placeholder');
    expect(card.getAttribute('data-conversation-id')).toBe(AVAILABILITY);
    const claude = within(card).getByTestId('popped-status');
    expect(claude.textContent).toContain('Overwrite the generated migration?');
    expect(claude.querySelector('[data-provider-mark]')).toBeNull();
    // Real grok titles its tool call "Write `<path>`" (TF 10.5), and GrokDriver copies that onto the request.
    act(() => waitOn({ ...write, title: 'Write `/Users/alex/Projects/harbor/a.txt`' }));
    await waitFor(() => expect(screen.getByTestId('popped-status').textContent).toContain('Allow Grok to use Write?'));
    expect(screen.getByTestId('popped-status').querySelector('[data-provider-mark="grok"]')).toBeTruthy();
    expect(screen.getByTestId('popped-status').textContent).not.toContain('Write `');
    act(() => waitOn(write));
    await waitFor(() => expect(screen.getByTestId('popped-status').textContent).toContain('Allow Grok to use Write?'));
    expect(screen.getByTestId('popped-status').textContent).not.toContain('Claude');
    expect(screen.getByTestId('project-out-hint').textContent).toBe('Answer it in its window');
  });
});

describe('a popped session whose project is out', () => {
  beforeEach(() => {
    useWindowsStore.getState().apply({ popped: [AVAILABILITY], handover: [], projects: [HARBOR] });
    window.history.replaceState(null, '', `/#/s/${AVAILABILITY}`);
    useUiStore.setState({ route: { name: 'session', conversationId: AVAILABILITY, tab: 'chat' } });
  });

  it('keeps the popped card, which says it goes back to Harbor’s window and offers no Move back here', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    render(<App />);
    const card = await screen.findByTestId('popped-placeholder');
    expect(card.getAttribute('data-conversation-id')).toBe(AVAILABILITY);
    expect(screen.queryByTestId('project-out-placeholder')).toBeNull();
    expect(screen.getByTestId('popped-lede').textContent).toBe(
      'Its chat, files, terminals and browser are there. Closing that window brings it back to Harbor’s window.');
    expect(screen.queryByText(/brings it back here/)).toBeNull();
    expect(screen.queryByTestId('popped-move-back')).toBeNull();
    fireEvent.click(screen.getByTestId('popped-show-window'));
    expect(focus).toHaveBeenCalledWith(AVAILABILITY, undefined);
  });

  it('its row menu says Move Back to Project Window', async () => {
    const dock = vi.spyOn(api.windows, 'dock').mockResolvedValue({});
    render(<App />);
    await screen.findByTestId('popped-placeholder');
    const items = within(await openRowMenu(AVAILABILITY)).getAllByRole('menuitem');
    expect(items[0]!.textContent).toContain('Show Window');
    expect(items[1]!.textContent).toContain('Move Back to Project Window');
    expect(items.some((el) => el.textContent?.includes('Move Back to Main Window'))).toBe(false);
    expect(items.some((el) => el.textContent?.includes('Show in Project Window'))).toBe(false);
    fireEvent.click(items[1]!);
    await act(tick);
    expect(dock).toHaveBeenCalledWith(AVAILABILITY);
  });
});

describe('where a session needing you is, for one a project window holds', () => {
  it('the "N need you" pill says "Project window" for it, "Own window" for one out on its own', async () => {
    render(<TooltipProvider><NeedYouPill /></TooltipProvider>);
    fireEvent.click(await screen.findByTestId('need-you-pill'));
    const rowOf = async (id: string) => (await screen.findAllByTestId('need-you-row')).find((r) => r.getAttribute('data-conversation-id') === id)!;
    expect((await rowOf(CARER)).textContent).toContain('Project window');
    expect((await rowOf(AVAILABILITY)).textContent).toContain('Project window');
    expect((await rowOf(CARER)).textContent).not.toContain('Main window');
    act(() => useWindowsStore.getState().apply({ popped: [AVAILABILITY], handover: [], projects: [HARBOR] }));
    expect((await rowOf(AVAILABILITY)).textContent).toContain('Own window');
    expect((await rowOf(CARER)).textContent).toContain('Project window');
    // Back in the main window: it says so.
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] }));
    expect((await rowOf(CARER)).textContent).toContain('Main window');
  });

  it('the Inbox row labels it "Project window", one out on its own "Own window", and one here nothing', () => {
    const renderRow = (id: string) => {
      const item = inboxItem(id);
      const now = Date.now();
      return render(
        <TooltipProvider>
          <InboxRow item={item} line={rowLine(item, { now, cwd: item.summary.conversation.cwd })} time={rowTime(item, now)} projectName="Harbor" />
        </TooltipProvider>,
      );
    };
    let r = renderRow(CARER);
    expect(within(r.container).getByTestId('own-window-badge').textContent).toBe('Project window');
    r.unmount();
    act(() => useWindowsStore.getState().apply({ popped: [AVAILABILITY], handover: [], projects: [HARBOR] }));
    r = renderRow(AVAILABILITY);
    expect(within(r.container).getByTestId('own-window-badge').textContent).toBe('Own window');
    r.unmount();
    act(() => useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] }));
    r = renderRow(CARER);
    expect(within(r.container).queryByTestId('own-window-badge')).toBeNull();
  });

  it('the Inbox detail says "In its project’s window", and its Open session is Show window', () => {
    const renderHeader = (id: string) => render(
      <TooltipProvider>
        <DetailHeader
          item={inboxItem(id)} titleId="t" titleRef={createRef()} projectName="Harbor"
          onDismissNote={() => {}} onPrev={() => {}} onNext={() => {}} onOpen={() => {}} onCopyResume={() => {}}
        />
      </TooltipProvider>,
    );
    let r = renderHeader(CARER);
    expect(within(r.container).getByTestId('own-window-badge').textContent).toBe('In its project’s window');
    expect(within(r.container).getByTestId('inbox-open-session').textContent).toContain('Show window');
    r.unmount();
    act(() => useWindowsStore.getState().apply({ popped: [AVAILABILITY], handover: [], projects: [HARBOR] }));
    r = renderHeader(AVAILABILITY);
    expect(within(r.container).getByTestId('own-window-badge').textContent).toBe('In its own window');
    r.unmount();
  });
});
