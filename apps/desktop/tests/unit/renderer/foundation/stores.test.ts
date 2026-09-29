// @vitest-environment jsdom
// Store event handling against the mock backend: lib/api.ts falls back to the mock in jsdom (no window.mux), so actions that
// emit MuxEvents flow back into the stores through connectStoreEvents().
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { accountAvailability } from '@shared/accounts';
import { api, isMock, mockScenario } from '../../../../src/renderer/src/lib/api';
import { applyEventToStores, connectStoreEvents, loadInitialData, noticeMessage } from '../../../../src/renderer/src/lib/bootstrap';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { resolveTheme, useAppStore } from '../../../../src/renderer/src/state/appStore';
import { groupSummariesByProject, useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { RIGHT_PANEL_AUTO_HIDE_WIDTH, selectRightPanelVisible, useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';

let disconnect: () => void;
beforeAll(async () => {
  disconnect = connectStoreEvents();
  await loadInitialData();
});
afterAll(() => disconnect());

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('bootstrap + stores with the mock', () => {
  it('uses the default mock scenario in a plain browser and loads every store', () => {
    expect(isMock).toBe(true);
    expect(mockScenario).toBe('default');
    expect(useAppStore.getState().status).toBe('ready');
    expect(useAppStore.getState().settings?.onboardingComplete).toBe(true);
    expect(useAccountsStore.getState().accounts.map((a) => a.alias)).toEqual(['claude', 'claude-work', 'claude-client', 'claude-ops']);
    expect(Object.keys(useUsageStore.getState().states)).toHaveLength(4);
    const p = useProjectsStore.getState();
    expect(p.projects.map((x) => x.name)).toEqual(['Harbor', 'Tempo', 'Lumen Studio', 'Nimbus API']);
    expect(p.summaries.length).toBe(11);   // 10 sessions + the sample routine's run (listed on the Routines page's Runs tab)
    expect(p.recentRepos.length).toBeGreaterThan(0);
    expect(p.activity[0]?.text).toBe('Switched Harbor to claude-work');   // newest first
    expect(Object.values(p.status)).toEqual(['ready', 'ready', 'ready', 'ready']);
    expect(groupSummariesByProject(p.summaries).get('proj-harbor')?.map((s) => s.conversation.title)[0]).toBe('Carer home layout pass');
  });

  it('applies accounts.changed from an alias update and activity.added from a new account', async () => {
    await api.accounts.update('acc-claude-client', { alias: 'claude-studio' });
    await tick();
    const client = useAccountsStore.getState().accounts.find((a) => a.id === 'acc-claude-client');
    expect(client).toMatchObject({ alias: 'claude-studio', monogram: 'CS' });
    await useAccountsStore.getState().update('acc-claude-client', { alias: 'claude-client' });
    expect(useAccountsStore.getState().accounts.find((a) => a.id === 'acc-claude-client')?.monogram).toBe('CC');
  });

  it('tracks login attempts from login.changed', async () => {
    const attempt = await api.accounts.beginLogin({ reloginAccountId: 'acc-claude-ops' });
    await tick();
    expect(useAccountsStore.getState().loginAttempts[attempt.attemptId]?.state).toBe('starting');
    await api.accounts.cancelLogin(attempt.attemptId);
    await tick();
    expect(useAccountsStore.getState().loginAttempts[attempt.attemptId]?.state).toBe('cancelled');
  });

  it('setDefault updates appStore settings', async () => {
    await useAccountsStore.getState().setDefault('acc-claude-work');
    expect(useAppStore.getState().settings?.defaultAccountId).toBe('acc-claude-work');
    await useAccountsStore.getState().setDefault(null);
    expect(useAppStore.getState().settings?.defaultAccountId).toBeUndefined();
  });

  it('applies usage.changed and caches rankFor until usage changes', async () => {
    const first = await useUsageStore.getState().rankFor('conv-carer-home');
    expect(first.length).toBe(4);                                    // rankAccounts: one candidate per account…
    expect(first.at(-1)).toMatchObject({ accountId: 'acc-claude-work', eligible: false, reason: 'current account' });   // …current last
    expect(await useUsageStore.getState().rankFor('conv-carer-home')).toBe(first);   // cached identity
    await api.usage.refresh();
    await tick();
    expect(useUsageStore.getState().ranks).toEqual({});
    const work = useAccountsStore.getState().accounts.find((a) => a.id === 'acc-claude-work')!;
    expect(accountAvailability(work, useUsageStore.getState().states[work.id]).kind).toBe('limited');
  });

  it('applies summaries.changed, conversation.updated and activity.added', async () => {
    await api.conversations.rename('conv-routine-editor', 'Routine editor pass');
    await tick();
    const summary = useProjectsStore.getState().summaries.find((s) => s.conversation.id === 'conv-routine-editor');
    expect(summary?.conversation.title).toBe('Routine editor pass');

    const created = await api.conversations.create('proj-tempo', { accountId: 'acc-claude', title: 'Tempo calendar polish' });
    await tick();
    expect(useProjectsStore.getState().summaries.some((s) => s.conversation.id === created.id)).toBe(true);
    expect(useProjectsStore.getState().activity[0]).toMatchObject({ kind: 'session_created', conversationId: created.id });

    const entry = useProjectsStore.getState().activity[0]!;
    applyEventToStores({ type: 'activity.added', entry });   // duplicate ids are ignored
    expect(useProjectsStore.getState().activity.filter((a) => a.id === entry.id)).toHaveLength(1);

    await api.conversations.archive(created.id);
    await tick();
    expect(useProjectsStore.getState().summaries.some((s) => s.conversation.id === created.id)).toBe(false);
  });

  it('a conversation.updated for a session not listed yet lists it at once, until summaries.changed brings its summary', () => {
    const store = useProjectsStore.getState;
    const base = store().summaries[0]!.conversation;
    const fresh = {
      ...base, id: 'conv-berth-planner', title: 'Berth planner', segments: [], initialAccountId: 'acc-claude', archived: undefined,
      worktree: { path: '/Users/alex/.muxcode/worktrees/harbor/berth-planner', branch: 'session/berth-planner', baseBranch: 'main', createdByApp: true },
    };
    const before = store().summaries;
    applyEventToStores({ type: 'conversation.updated', conversation: fresh });
    expect(store().summaries[0]).toEqual({ conversation: fresh, status: 'idle', accountId: 'acc-claude', branch: 'session/berth-planner' });
    expect(store().summaries.slice(1)).toEqual(before);

    applyEventToStores({ type: 'conversation.updated', conversation: { ...fresh, id: 'conv-archived-elsewhere', archived: true } });
    expect(store().summaries.some((s) => s.conversation.id === 'conv-archived-elsewhere')).toBe(false);

    // Before the first summaries load, the load decides what is listed.
    const status = store().status;
    useProjectsStore.setState({ status: { ...status, summaries: 'loading' } });
    applyEventToStores({ type: 'conversation.updated', conversation: { ...fresh, id: 'conv-before-load' } });
    expect(store().summaries.some((s) => s.conversation.id === 'conv-before-load')).toBe(false);
    useProjectsStore.setState({ status });

    applyEventToStores({ type: 'summaries.changed', summaries: before });
    expect(store().summaries).toEqual(before);
  });

  it('applies projects.changed and resolves the selected project from a conversation', async () => {
    await api.projects.update('proj-nimbus', { name: 'Nimbus Core' });
    await tick();
    expect(useProjectsStore.getState().projects.find((p) => p.id === 'proj-nimbus')?.name).toBe('Nimbus Core');
    useProjectsStore.getState().select({ conversationId: 'conv-pr-review' });
    expect(useProjectsStore.getState().selectedProjectId).toBe('proj-lumen');
  });

  it('starts a notice about a session with its title, unless the window shows that session (§5.10 session windows)', () => {
    const summaries = useProjectsStore.getState().summaries;
    const target = summaries.find((x) => x.conversation.id === 'conv-pr-review')!.conversation;
    const about = { type: 'notice', level: 'warn', message: 'Bypass permissions is off in Settings, so this session dropped to Ask.', conversationId: target.id } as const;
    const prefixed = `“${target.title}”: ${about.message}`;
    expect(noticeMessage(about, { name: 'home' }, summaries)).toBe(prefixed);
    expect(noticeMessage(about, { name: 'session', conversationId: 'conv-other', tab: 'chat' }, summaries)).toBe(prefixed);
    expect(noticeMessage(about, { name: 'session', conversationId: target.id, tab: 'files' }, summaries)).toBe(about.message);
    expect(noticeMessage(about, { name: 'handoff', conversationId: target.id, toAccountId: 'acct-x' }, summaries)).toBe(about.message);
    expect(noticeMessage({ ...about, conversationId: 'conv-gone' }, { name: 'home' }, summaries)).toBe(about.message);   // no title known
    const { conversationId: _, ...appLevel } = about;
    expect(noticeMessage(appLevel, { name: 'home' }, summaries)).toBe(about.message);

    // Through the event: the toast says which session.
    useUiStore.getState().navigate({ name: 'home' });
    emitLocalMuxEvent(about);
    const n = useAppStore.getState().notices.at(-1)!;
    expect(n).toMatchObject({ level: 'warn', message: prefixed });
    useAppStore.getState().dismissNotice(n.id);
  });

  it('turns notice events into toasts', () => {
    emitLocalMuxEvent({ type: 'notice', level: 'warn', message: 'claude-ops needs reconnecting' });
    const n = useAppStore.getState().notices.at(-1);
    expect(n).toMatchObject({ level: 'warn', message: 'claude-ops needs reconnecting' });
    useAppStore.getState().dismissNotice(n!.id);
    expect(useAppStore.getState().notices.some((x) => x.id === n!.id)).toBe(false);
  });
});

describe('appStore theme + uiStore panels', () => {
  it('resolves the theme: override > explicit setting > system; dark before settings load', () => {
    expect(resolveTheme(undefined, 'light')).toBe('dark');
    expect(resolveTheme('system', 'light')).toBe('light');
    expect(resolveTheme('light', 'dark')).toBe('light');
    expect(resolveTheme('light', 'dark', 'dark')).toBe('dark');
  });

  it('toggleTheme persists the flipped theme', async () => {
    const before = useAppStore.getState().theme;
    await useAppStore.getState().toggleTheme();
    expect(useAppStore.getState().theme).not.toBe(before);
    expect((await api.app.getInfo()).settings.theme).toBe(useAppStore.getState().theme);
  });

  it('uiScale persists, snaps, and stops dead at both ends of the ladder', async () => {
    const app = useAppStore.getState;
    await app().setUiScale(1.2);
    expect((await api.app.getInfo()).settings.uiScale).toBe(1.2);
    await app().setUiScale(1.17);                       // off-ladder values never reach the setting
    expect(app().settings?.uiScale).toBe(1.2);

    await app().stepUiScale(1);
    expect(app().settings?.uiScale).toBe(1.3);
    // Spamming the shortcut saturates rather than walking off the ladder.
    for (let i = 0; i < 10; i++) await app().stepUiScale(1);
    expect(app().settings?.uiScale).toBe(1.5);
    for (let i = 0; i < 20; i++) await app().stepUiScale(-1);
    expect(app().settings?.uiScale).toBe(0.9);

    // At the end it writes nothing at all, rather than re-writing the same value.
    const calls = vi.spyOn(api.app, 'updateSettings');
    await app().stepUiScale(-1);
    expect(calls).not.toHaveBeenCalled();
    calls.mockRestore();

    await app().setUiScale(1);
  });

  it('hides the right panel below 1180 px unless revealed with the toggle, and persists the preference', async () => {
    const ui = useUiStore.getState;
    useUiStore.setState({ rightPanelOpen: true, rightPanelForced: false, windowWidth: 1440 });
    expect(selectRightPanelVisible(ui())).toBe(true);
    ui().setWindowWidth(RIGHT_PANEL_AUTO_HIDE_WIDTH - 80);
    expect(selectRightPanelVisible(ui())).toBe(false);
    ui().toggleRightPanel();   // reveal while narrow
    expect(selectRightPanelVisible(ui())).toBe(true);
    ui().toggleRightPanel();
    expect(selectRightPanelVisible(ui())).toBe(false);
    await tick();
    expect(useAppStore.getState().settings?.rightPanelOpen).toBe(false);
    ui().setWindowWidth(1440);
    ui().toggleRightPanel();
    expect(selectRightPanelVisible(ui())).toBe(true);
  });

  it('keeps one modal overlay at a time', () => {
    const ui = useUiStore.getState;
    ui().openSwitcher({ conversationId: 'conv-carer-home' });
    ui().setPaletteOpen(true);
    expect(ui().switcher).toBeNull();
    ui().openNewSession({ projectId: 'proj-harbor' });
    expect(ui().paletteOpen).toBe(false);
    ui().openSignIn({ reloginAccountId: 'acc-claude-ops' });
    expect(ui().signIn).toEqual({ reloginAccountId: 'acc-claude-ops' });
    ui().closeAllOverlays();
    expect([ui().paletteOpen, ui().switcher, ui().signIn, ui().newSession, ui().newWorkspaceOpen]).toEqual([false, null, null, null, false]);
  });
});
