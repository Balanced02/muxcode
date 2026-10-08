// @vitest-environment jsdom
// SessionView against the mock backend (default scenario: claude-work limited on "Carer home layout pass"): header, rename,
// toolbar tabs, availability banner, disabled composer; plus sessionAvailability for limited / disconnected accounts.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AccountUsageState, LiveSessionState } from '@shared/models';
import { AvailabilityBanner, sessionAvailability } from '../../../../src/renderer/src/components/session/AvailabilityBanner';
import { SessionView } from '../../../../src/renderer/src/components/session/SessionView';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { ACCOUNTS, installDomShims } from './fixtures';

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load()]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

const CONV = 'conv-carer-home';

async function renderSession(tab: 'chat' | 'tasks' = 'chat') {
  render(<SessionView conversationId={CONV} tab={tab} />);
  await waitFor(() => expect(useSessionStore.getState().sessions[CONV]?.status).toBe('ready'));
}

describe('SessionView', () => {
  it('renders the header meta, tabs with counts, the MCP indicator and the account chip', async () => {
    await renderSession();
    const header = screen.getByTestId('session-header');
    expect(within(header).getByTestId('session-title').textContent).toBe('Carer home layout pass');
    expect(header.textContent).toContain('7 messages');
    expect(header.textContent).toContain('38k context');
    expect(header.textContent).toContain('Saved locally');
    expect(within(header).getByRole('button', { name: 'Model: Opus' })).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Session account: claude-work' })).toBeTruthy();

    const tabs = screen.getAllByRole('tab');
    // Agents: the mock's running background work (mock/backgroundMock.ts): the verify workflow, two chat sub-agents, a disk-live
    // sub-agent, the researcher (web / read / search monitors), a dev-server shell and a deploy monitor.
    expect(tabs.map((t) => t.textContent)).toEqual(['Chat', 'Files', 'Git9', 'Tasks2', 'Agents7', 'Terminal', 'Browser']);
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('mcp-indicator').textContent).toContain('3 MCP servers');
    expect(screen.getByTestId('mcp-indicator').textContent).toContain('from claude-work');
    expect(screen.getByTestId('continuation-divider')).toBeTruthy();
  });

  it('the header shows no message count while the transcript loads ("0 messages" would read as lost history)', async () => {
    const sessions = { ...useSessionStore.getState().sessions };
    delete sessions[CONV];
    useSessionStore.setState({ sessions });
    const realOpen = api.conversations.open.bind(api.conversations);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(api.conversations, 'open').mockImplementation(async (...args: Parameters<typeof api.conversations.open>) => {
      await gate;
      return realOpen(...args);
    });
    render(<SessionView conversationId={CONV} tab="chat" />);
    const header = screen.getByTestId('session-header');
    await waitFor(() => expect(useSessionStore.getState().sessions[CONV]?.status).toBe('loading'));
    expect(header.textContent).not.toMatch(/\d+ messages?/);
    expect(within(header).getByTestId('session-header-messages-loading')).toBeTruthy();
    await act(async () => release());
    await waitFor(() => expect(useSessionStore.getState().sessions[CONV]?.status).toBe('ready'));
    expect(header.textContent).toContain('7 messages');
    expect(within(header).queryByTestId('session-header-messages-loading')).toBeNull();
  });

  it('shows the availability banner for the limited account; its actions open the switcher and the accounts view', async () => {
    await renderSession();
    const banner = screen.getByTestId('availability-banner');
    expect(banner.textContent).toContain("claude-work isn't available for new requests");
    expect(banner.textContent).toMatch(/Session limit resets at .+ \(in 1h 1\dm\)\. You can wait, or continue this session with another connected account\./);
    fireEvent.click(within(banner).getByRole('button', { name: 'Switch account' }));
    expect(useUiStore.getState().switcher).toEqual({ conversationId: CONV });

    const textarea = screen.getByRole('textbox', { name: 'Message Claude' }) as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
    expect(textarea.placeholder).toContain("claude-work isn't available");

    fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('availability-banner')).toBeNull();
    // The inline limit card brings it back.
    await act(async () => {
      fireEvent.click(within(screen.getByTestId('limit-card')).getByRole('button', { name: /Options in the banner/ }));
    });
    expect(screen.getByTestId('availability-banner')).toBeTruthy();

    fireEvent.click(within(screen.getByTestId('availability-banner')).getByRole('button', { name: 'View account' }));
    await waitFor(() => expect(window.location.hash).toBe('#/accounts'));
  });

  it("offers the composer's Stop only while a turn runs: a process still starting has none for main's interrupt to stop (§5.8)", async () => {
    await renderSession();
    const setPhase = (phase: LiveSessionState['phase']) => act(() => {
      const sessions = useSessionStore.getState().sessions;
      const entry = sessions[CONV]!;
      useSessionStore.setState({ sessions: { ...sessions, [CONV]: { ...entry, live: { ...entry.live!, phase } } } });
    });
    setPhase('starting');
    expect(screen.getByRole('button', { name: 'Queue message' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    setPhase('running');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it("puts the background time-limit notice in the composer's slot, above the card; above a waiting permission card instead (DESIGN §6.1)", async () => {
    await renderSession();
    // The mock's dev server is about 4 minutes from its estimate and its preview server stopped at its limit: one notice for both.
    const composer = screen.getByTestId('composer');
    const notice = await within(composer).findByTestId('limit-notice');
    expect(notice.dataset.state).toBe('several');
    expect(notice.textContent).toContain('2 background commands are at or near their time limit');
    // A permission waits: the notice moves above the card, so the card that needs a decision stays next to the input.
    act(() => {
      const sessions = useSessionStore.getState().sessions;
      const entry = sessions[CONV]!;
      const pendingPermissions = [{ requestId: 'perm-limit', toolName: 'Bash', displayName: 'Bash', toolUseId: 'toolu_limit', input: { command: 'npm test' }, createdAt: Date.now() }];
      useSessionStore.setState({ sessions: { ...sessions, [CONV]: { ...entry, live: { ...entry.live!, phase: 'requires_action', pendingPermissions } } } });
    });
    const moved = screen.getByTestId('limit-notice');
    expect(within(screen.getByTestId('composer')).queryByTestId('limit-notice')).toBeNull();
    expect(moved.compareDocumentPosition(screen.getByTestId('permission-prompt')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renames the session by double-click: Enter saves, Esc cancels', async () => {
    const rename = vi.spyOn(api.conversations, 'rename');
    await renderSession();
    fireEvent.doubleClick(screen.getByTestId('session-title'));
    let input = screen.getByRole('textbox', { name: 'Session title' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Draft title' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByTestId('session-title').textContent).toBe('Carer home layout pass');
    expect(rename).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Rename session' }));
    input = screen.getByRole('textbox', { name: 'Session title' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Carer home header fix' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(rename).toHaveBeenCalledWith(CONV, 'Carer home header fix');
    expect(screen.getByTestId('session-title').textContent).toBe('Carer home header fix');
    await waitFor(() => expect(useProjectsStore.getState().summaries.find((s) => s.conversation.id === CONV)?.conversation.title).toBe('Carer home header fix'));
  });

  it('switches tabs through the route and supports arrow keys in the tab list', async () => {
    await renderSession();
    fireEvent.click(screen.getByRole('tab', { name: /Files/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/s/conv-carer-home/files'));
    // ArrowLeft off the first tab wraps to the last, which is Browser (⌘7).
    fireEvent.keyDown(screen.getByRole('tab', { name: /Chat/ }), { key: 'ArrowLeft' });
    await waitFor(() => expect(window.location.hash).toBe('#/s/conv-carer-home/browser'));
  });

  it('renders the Tasks tab from the transcript', async () => {
    await renderSession('tasks');
    const tab = await screen.findByTestId('tasks-tab');
    expect(tab.textContent).toContain('2 of 4 completed');
  });

  it("the Agents tab's lead names its model as the header pill does: the chosen row, not the id the session runs", async () => {
    // SessionView hands AgentsTab the conversation's model as the chosen one and the live one as what runs (f48e1be): passing
    // `live.model ?? conversation.model` as the chosen model printed "claude-sonnet-5-5" under a pill that said "Sonnet".
    const sessions = { ...useSessionStore.getState().sessions };
    delete sessions[CONV];
    useSessionStore.setState({ sessions });
    const realOpen = api.conversations.open.bind(api.conversations);
    vi.spyOn(api.conversations, 'open').mockImplementation(async (...args: Parameters<typeof api.conversations.open>) => {
      const r = await realOpen(...args);
      return { ...r, conversation: { ...r.conversation, model: 'sonnet' }, live: r.live && { ...r.live, model: 'claude-sonnet-5-5' } };
    });
    render(<SessionView conversationId={CONV} tab="agents" />);
    await waitFor(() => expect(useSessionStore.getState().sessions[CONV]?.status).toBe('ready'));
    expect(useSessionStore.getState().sessions[CONV]?.live?.model).toBe('claude-sonnet-5-5');
    const lead = await screen.findByTestId('lead-node');
    await waitFor(() => expect([...lead.querySelectorAll('span.font-mono')].map((e) => e.textContent)).toEqual(['claude-work', 'Sonnet']));
    expect(lead.textContent).not.toContain('claude-sonnet-5-5');
  });
});

describe('sessionAvailability', () => {
  const now = Date.UTC(2026, 8, 16, 12);
  const liveState = (patch: Partial<LiveSessionState>): LiveSessionState => ({
    conversationId: 'c', phase: 'idle', mode: 'chat', accountId: ACCOUNTS.work.id, permissionMode: 'default', pendingPermissions: [], ...patch,
  });

  it('limited from a usage block or the live session limit; disconnected wins; nothing when available', () => {
    const block = { accountId: ACCOUNTS.work.id, kind: 'five_hour' as const, scope: 'account' as const, resetsAt: now + 3_600_000, observedAt: now };
    const usage: AccountUsageState = { accountId: ACCOUNTS.work.id, probing: false, block };
    expect(sessionAvailability(ACCOUNTS.work, usage, undefined, now)).toEqual({ kind: 'limited', block, resetsAt: block.resetsAt });
    expect(sessionAvailability(ACCOUNTS.work, undefined, liveState({ phase: 'limited', limit: { ...block, kind: 'seven_day' } }), now)).toMatchObject({ kind: 'limited', block: { kind: 'seven_day' } });
    expect(sessionAvailability({ ...ACCOUNTS.work, status: 'needs_signin' }, usage, undefined, now)).toEqual({ kind: 'disconnected' });
    expect(sessionAvailability(ACCOUNTS.work, { accountId: ACCOUNTS.work.id, probing: false, block: { ...block, resetsAt: now - 1 } }, liveState({}), now)).toBeUndefined();
    expect(sessionAvailability(undefined, usage, undefined, now)).toBeUndefined();
  });

  it("a lost sign-in's banner says which before the way on, and Reconnect signs in again (§5.6)", () => {
    const onReconnect = vi.fn();
    const noop = () => {};
    const account = { ...ACCOUNTS.work, status: 'needs_signin' as const, signInLost: { reason: 'expired' as const, at: now } };
    render(<AvailabilityBanner account={account} state={{ kind: 'disconnected' }} onSwitchAccount={noop} onViewAccount={noop} onReconnect={onReconnect} onDismiss={noop} />);
    const banner = screen.getByTestId('availability-banner');
    expect(banner.textContent).toContain(`${ACCOUNTS.work.alias} needs to be connected again`);
    expect(banner.textContent).toContain('Sign-in expired. Sign in again to keep working here, or continue this session with another connected account.');
    fireEvent.click(within(banner).getByRole('button', { name: 'Reconnect' }));
    expect(onReconnect).toHaveBeenCalledTimes(1);
    cleanup();
    render(<AvailabilityBanner account={{ ...ACCOUNTS.work, status: 'needs_signin' }} state={{ kind: 'disconnected' }} onSwitchAccount={noop} onViewAccount={noop} onReconnect={noop} onDismiss={noop} />);
    expect(screen.getByTestId('availability-banner').textContent).toContain('Sign in again to keep working here');
    expect(screen.getByTestId('availability-banner').textContent).not.toContain('Sign-in');
    cleanup();
  });
});
