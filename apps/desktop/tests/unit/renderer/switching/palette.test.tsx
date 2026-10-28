// @vitest-environment jsdom
// Command palette (DESIGN §6.6): fuzzy ranking, sections and recents, keyboard (↑↓ ↵ ⌘↵), context chip, commands wired to the stores.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { EarlierHistory } from '@shared/ipc';
import { CommandPalette } from '../../../../src/renderer/src/components/palette/CommandPalette';
import { buildCommands, suggestAccount } from '../../../../src/renderer/src/components/palette/commands';
import { fuzzyScore } from '../../../../src/renderer/src/components/palette/fuzzy';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import {
  PALETTE_RECENT_KEY, flattenSections, rankCommands, usePaletteStore, type RankableCommand,
} from '../../../../src/renderer/src/state/paletteStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { account, flush, installDomPolyfills, limitedUsage, loadMockStores, summary as sessionSummary } from './helpers';

const cmd = (id: string, section: RankableCommand['section'], label: string, meta?: string): RankableCommand => ({ id, section, label, meta });
const COMMANDS: RankableCommand[] = [
  cmd('switch-account', 'accounts', 'Switch account for this session', 'claude-work → claude'),
  cmd('continue-other-account', 'accounts', 'Continue session with another account', 'carries local context'),
  cmd('add-account', 'accounts', 'Add Claude account', 'OAuth'),
  cmd('new-session', 'session', 'New session in Harbor'),
  cmd('show-git-changes', 'session', 'Show git changes', '6 files'),
  cmd('open-project:tempo', 'projects', 'Open project — Tempo', '~/Projects/tempo'),
  cmd('mission-control', 'projects', 'Mission Control'),
  cmd('settings', 'app', 'Settings'),
  cmd('toggle-theme', 'app', 'Toggle theme'),
];

describe('fuzzy ranking (pure)', () => {
  it('matches subsequences and prefers word starts, runs and prefixes', () => {
    expect(fuzzyScore('sw acc', 'Switch account for this session')).toBeGreaterThan(0);
    expect(fuzzyScore('xyz', 'Switch account for this session')).toBe(0);
    expect(fuzzyScore('', 'anything')).toBe(1);
    expect(fuzzyScore('gc', 'Show git changes')).toBeGreaterThan(fuzzyScore('gc', 'Toggle theme cache'));
    expect(fuzzyScore('set', 'Settings')).toBeGreaterThan(fuzzyScore('set', 'Reset alias'));
    expect(fuzzyScore('term', 'Open terminal')).toBeGreaterThan(fuzzyScore('term', 'Toggle theme ermine'));
    // every token must match
    expect(fuzzyScore('switch zebra', 'Switch account')).toBe(0);
  });

  it('rankCommands: sections in order without a query, Recent first (existing commands only, no duplicates)', () => {
    const sections = rankCommands(COMMANDS, '', ['mission-control', 'gone', 'settings']);
    expect(sections.map((s) => s.id)).toEqual(['recent', 'accounts', 'session', 'projects', 'app']);
    expect(sections[0]!.commands.map((c) => c.id)).toEqual(['mission-control', 'settings']);
    const flat = flattenSections(sections).map((c) => c.id);
    expect(flat.filter((id) => id === 'settings')).toHaveLength(1);
    expect(flat).toHaveLength(COMMANDS.length);
  });

  it('rankCommands with a query: only matches, best first; the section of the best match leads', () => {
    const flat = (q: string, recent: string[] = []) => flattenSections(rankCommands(COMMANDS, q, recent)).map((c) => c.id);
    expect(flat('sw acc')[0]).toBe('switch-account');
    expect(flat('mission')).toEqual(['mission-control']);
    expect(flat('tempo')).toEqual(['open-project:tempo']);
    expect(flat('git')[0]).toBe('show-git-changes');
    expect(rankCommands(COMMANDS, 'theme').map((s) => s.id)).toEqual(['app']);
    expect(flat('zzzz')).toEqual([]);
    // recents break near-ties
    const tie = [cmd('a', 'app', 'Open alpha'), cmd('b', 'app', 'Open alpha')];
    expect(flattenSections(rankCommands(tie, 'open', ['b'])).map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('suggestAccount skips the current, limited and disconnected accounts and prefers weekly headroom', () => {
    const now = 1_800_000_000_000;
    const accounts = [account('a1', 'claude'), account('a2', 'claude-work'), account('a3', 'claude-client'), account('a4', 'claude-ops', { status: 'needs_signin' })];
    const week = (id: string, pct: number) => ({
      accountId: id, probing: false,
      snapshot: { accountId: id, source: 'probe' as const, observedAt: now, windows: [{ key: 'seven_day' as const, label: 'Weekly', usedPct: pct, resetsAt: now + 1e9 }] },
    });
    const usage = { a1: limitedUsage('a1', now), a2: week('a2', 70), a3: week('a3', 20) };
    expect(suggestAccount({ accounts, usage, now }, 'a2')?.alias).toBe('claude-client');
    expect(suggestAccount({ accounts, usage, now }, 'a3')?.alias).toBe('claude-work');
    expect(suggestAccount({ accounts, usage, project: { id: 'p', name: 'Harbor', path: '/Users/alex/Projects/harbor', addedAt: 0, allowedAccountIds: ['a1', 'a2'] }, now }, 'a2')).toBeUndefined();
  });

  it('"Continue session with another account" says summary only when the suggestion runs another provider (DESIGN §6.6, §2e)', () => {
    const now = 1_800_000_000_000;
    const accounts = [account('a1', 'claude'), account('a2', 'claude-work'), account('a-grok', 'grok-team', { provider: 'grok' })];
    const week = (id: string, pct: number) => ({
      accountId: id, probing: false,
      snapshot: { accountId: id, source: 'probe' as const, observedAt: now, windows: [{ key: 'seven_day' as const, label: 'Weekly', usedPct: pct, resetsAt: now + 1e9 }] },
    });
    const meta = (usage: Parameters<typeof buildCommands>[0]['usage'], grokSessions?: boolean) => buildCommands({
      route: { name: 'session', conversationId: 'conv-1', tab: 'chat' }, summary: sessionSummary('conv-1', 'p-harbor', 'idle', { accountId: 'a2' }),
      projects: [], accounts, usage, theme: 'dark', now, ...(grokSessions ? { grokSessions } : {}),
    }).find((c) => c.id === 'continue-other-account')!.meta;
    // A Claude account with room leads (never another provider ahead of it), and carries the whole conversation.
    expect(meta({ a1: week('a1', 20), 'a-grok': week('a-grok', 5) }, true)).toBe('carries local context');
    // None can: the Grok account is the suggestion, and it takes a summary or a clean start.
    expect(meta({ a1: limitedUsage('a1', now), 'a-grok': week('a-grok', 5) }, true)).toBe('grok-team · summary only');
    expect(meta({ a1: limitedUsage('a1', now), 'a-grok': week('a-grok', 5) })).toBe('carries local context');   // no Grok sessions: never suggested
  });
});

describe('CommandPalette (mock backend)', () => {
  let disconnect: () => void;
  beforeAll(async () => {
    installDomPolyfills();
    disconnect = await loadMockStores();
  });
  afterAll(() => disconnect());
  beforeEach(() => {
    window.localStorage.removeItem(PALETTE_RECENT_KEY);
    usePaletteStore.setState({ recent: [] });
    window.location.hash = '#/s/conv-carer-home';
    useUiStore.setState({ route: { name: 'session', conversationId: 'conv-carer-home', tab: 'chat' }, newSession: null, switcher: null, paletteOpen: true });
    useProjectsStore.getState().select({ conversationId: 'conv-carer-home' });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const renderOpen = () => {
    const onOpenChange = vi.fn();
    render(<CommandPalette open onOpenChange={onOpenChange} />);
    return { onOpenChange, input: screen.getByRole('combobox', { name: 'Search commands' }) };
  };
  const activeOption = () => screen.getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true');

  it('offers Add Grok account (a device code) only with a grok found', () => {
    const base = { route: { name: 'home' as const }, projects: [], accounts: [], usage: {}, theme: 'dark' as const };
    const grok = buildCommands({ ...base, grokSessions: true, grokSignIn: true }).find((c) => c.id === 'add-grok-account')!;
    expect(grok).toMatchObject({ section: 'accounts', label: 'Add Grok account', meta: 'device code' });
    grok.run();
    expect(useUiStore.getState().signIn).toEqual({ provider: 'grok' });
    useUiStore.getState().closeSignIn();
    expect(buildCommands({ ...base, grokSessions: true }).some((c) => c.id === 'add-grok-account')).toBe(false);
  });

  it('lists the session commands with the context chip and footer count', async () => {
    renderOpen();
    await flush();
    expect(screen.getByTestId('palette-context').textContent).toBe('Carer home layout pass · claude-work');
    const ids = screen.getAllByRole('option').map((o) => o.getAttribute('data-command-id'));
    expect(ids.slice(0, 4)).toEqual(['switch-account', 'continue-other-account', 'add-account', 'rename-alias']);
    expect(ids).toContain('new-session');
    expect(ids).toContain('open-project:proj-tempo');
    expect(ids).toContain('add-project');
    expect(screen.getByRole('option', { name: /New session in Harbor/ })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Projects' }).textContent).toContain('Open project — Tempo');
    expect(screen.getByText(`${ids.length} commands`)).toBeTruthy();
    // switch meta: session account → best available account
    expect(screen.getByRole('option', { name: /Switch account for this session/ }).textContent).toContain('claude-work → claude-client');
  });

  it('the handoff command counts the loaded transcript\'s messages', async () => {
    const before = useSessionStore.getState().sessions;
    const at = (id: string, kind: 'user' | 'assistant_text') =>
      (kind === 'user' ? { kind, id, text: 'Fix it', ts: 1, segmentIndex: 0 } : { kind, id, text: 'Done.', ts: 2, segmentIndex: 0 }) as ChatItem;
    useSessionStore.setState({
      sessions: { ...before, 'conv-carer-home': { status: 'ready', items: [at('u1', 'user'), at('a1', 'assistant_text'), at('u2', 'user')], index: {}, earlier: { count: 20, messages: 11, taskItems: [] } satisfies EarlierHistory } },
    });
    try {
      renderOpen();
      await flush();
      expect(screen.getByRole('option', { name: /Summarise this session for handoff/ }).textContent).toContain('14 messages');
    } finally {
      useSessionStore.setState({ sessions: before });
    }
  });

  it('↓↑ move the highlight (wrapping), typing filters and resets it, ↵ runs and records a recent command', async () => {
    const { onOpenChange, input } = renderOpen();
    await flush();
    expect(activeOption()?.getAttribute('data-command-id')).toBe('switch-account');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeOption()?.getAttribute('data-command-id')).toBe('continue-other-account');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    // Wraps past the first entry to the very last one, which is the APP section's final command.
    expect(activeOption()?.getAttribute('data-command-id')).toBe('zoom-reset');
    expect(input.getAttribute('aria-activedescendant')).toBe(activeOption()!.id);

    fireEvent.change(input, { target: { value: 'mision' } });
    await flush();
    expect(activeOption()?.getAttribute('data-command-id')).toBe('mission-control');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await flush();
    expect(window.location.hash).toBe('#/mission');
    expect(usePaletteStore.getState().recent).toEqual(['mission-control']);
    expect(JSON.parse(window.localStorage.getItem(PALETTE_RECENT_KEY) ?? '[]')).toEqual(['mission-control']);
  });

  it('recent commands come first on the next open', async () => {
    usePaletteStore.getState().recordRun('settings');
    usePaletteStore.getState().recordRun('open-project:proj-tempo');
    renderOpen();
    await flush();
    expect(screen.getByRole('group', { name: 'Recent' })).toBeTruthy();
    const ids = screen.getAllByRole('option').map((o) => o.getAttribute('data-command-id'));
    expect(ids.slice(0, 2)).toEqual(['open-project:proj-tempo', 'settings']);
    expect(ids.filter((id) => id === 'settings')).toHaveLength(1);
  });

  it('⌘↵ runs "in a new session" where it applies (Open project → New session popover there), ↵ opens the switcher', async () => {
    const { input } = renderOpen();
    await flush();
    fireEvent.change(input, { target: { value: 'tempo' } });
    await flush();
    expect(activeOption()?.getAttribute('data-command-id')).toBe('open-project:proj-tempo');
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(useUiStore.getState().newSession).toEqual({ projectId: 'proj-tempo' });
    cleanup();
    usePaletteStore.getState().clearRecent();

    const second = renderOpen();
    await flush();
    fireEvent.keyDown(second.input, { key: 'Enter' });
    expect(useUiStore.getState().switcher).toEqual({ conversationId: 'conv-carer-home' });
  });

  it('shows the empty result and runs nothing', async () => {
    const { onOpenChange, input } = renderOpen();
    fireEvent.change(input, { target: { value: 'qqqqqq' } });
    await flush();
    expect(screen.getByRole('status').textContent).toBe('No commands match "qqqqqq".');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('"Continue session with another account" routes to the handoff for the best ranked account', async () => {
    const { input } = renderOpen();
    await flush();
    fireEvent.change(input, { target: { value: 'continue session' } });
    await flush();
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
      await flush(5);
    });
    expect(window.location.hash).toBe('#/s/conv-carer-home/handoff/acc-claude-client');
  });

  it('"Summarise this session for handoff" shows the message count (DESIGN §6.6), never internal segment counts', () => {
    const summary = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-carer-home')!;
    const multi = { ...summary, conversation: { ...summary.conversation, segments: [...summary.conversation.segments, ...summary.conversation.segments] } };
    const base = {
      route: { name: 'session' as const, conversationId: 'conv-carer-home', tab: 'chat' as const },
      summary: multi,
      projects: useProjectsStore.getState().projects,
      accounts: useAccountsStore.getState().accounts,
      usage: useUsageStore.getState().states,
      theme: 'dark' as const,
    };
    const meta = (c: Parameters<typeof buildCommands>[0]) => buildCommands(c).find((x) => x.id === 'summarise-handoff')!.meta;
    expect(meta({ ...base, messageCount: 14 })).toBe('14 messages');
    expect(meta({ ...base, messageCount: 1 })).toBe('1 message');
    expect(meta(base)).toBeUndefined();   // transcript not loaded: no count at all
    expect(meta({ ...base, messageCount: 0 })).toBeUndefined();
    for (const c of buildCommands({ ...base, messageCount: 14 })) expect(c.meta ?? '').not.toMatch(/segment/);
  });

  it('Stop / Interrupt stops a running turn, and is disabled when nothing runs (never a stop of the process, TF 5.8)', () => {
    const summary = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-carer-home')!;
    const base = {
      route: { name: 'session' as const, conversationId: 'conv-carer-home', tab: 'chat' as const },
      projects: useProjectsStore.getState().projects,
      accounts: useAccountsStore.getState().accounts,
      usage: useUsageStore.getState().states,
      theme: 'dark' as const,
    };
    const stop = (phase: 'running' | 'requires_action' | 'idle' | 'starting') =>
      buildCommands({ ...base, summary: { ...summary, live: { ...summary.live!, phase } } }).find((c) => c.id === 'stop-interrupt')!;
    const interrupt = vi.spyOn(useSessionStore.getState(), 'interrupt').mockResolvedValue(undefined);
    const stopSession = vi.spyOn(api.conversations, 'stop').mockResolvedValue(undefined);
    for (const phase of ['running', 'requires_action'] as const) {
      expect(stop(phase)).toMatchObject({ disabled: false, meta: 'stops this turn' });
      void stop(phase).run();
    }
    expect(interrupt).toHaveBeenCalledTimes(2);
    for (const phase of ['idle', 'starting'] as const) {
      expect(stop(phase)).toMatchObject({ disabled: true, meta: 'Claude is not working' });
      void stop(phase).run();
    }
    expect(interrupt).toHaveBeenCalledTimes(2);
    expect(stopSession).not.toHaveBeenCalled();
  });

  it('Stop / Interrupt on an idle Grok session says "Grok is not working" (DESIGN §6.22)', () => {
    const summary = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-carer-home')!;
    const base = {
      route: { name: 'session' as const, conversationId: 'conv-carer-home', tab: 'chat' as const },
      projects: useProjectsStore.getState().projects,
      accounts: useAccountsStore.getState().accounts,
      usage: useUsageStore.getState().states,
      theme: 'dark' as const,
    };
    const stop = (phase: 'running' | 'idle' | 'starting') =>
      buildCommands({ ...base, summary: { ...summary, live: { ...summary.live!, provider: 'grok', phase } } }).find((c) => c.id === 'stop-interrupt')!;
    expect(stop('running')).toMatchObject({ disabled: false, meta: 'stops this turn' });
    expect(stop('idle')).toMatchObject({ disabled: true, meta: 'Grok is not working' });
    expect(stop('starting')).toMatchObject({ disabled: true, meta: 'Grok is not working' });
  });

  it('permission-mode commands: one per mode, bypass gated by the Settings opt-in, plus Cycle ⇧⇥ (PERMISSION_SPEC §D6)', () => {
    const summary = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-carer-home')!;
    const base = {
      route: { name: 'session' as const, conversationId: 'conv-carer-home', tab: 'chat' as const },
      summary,
      projects: useProjectsStore.getState().projects,
      accounts: useAccountsStore.getState().accounts,
      usage: useUsageStore.getState().states,
      theme: 'dark' as const,
    };
    const current = useAppStore.getState().settings!;
    const build = (allowBypass: boolean) => {
      useAppStore.setState({ settings: { ...current, allowBypassPermissions: allowBypass } });
      return buildCommands(base);
    };
    try {
      const off = build(false);
      const modeCmds = off.filter((c) => c.id.startsWith('set-permission-mode:'));
      expect(modeCmds.map((c) => c.id)).toEqual(
        ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk'].map((m) => `set-permission-mode:${m}`));
      expect(off.find((c) => c.id === 'set-permission-mode:default')!.label).toBe('Permission mode: Ask');
      const bypassOff = off.find((c) => c.id === 'set-permission-mode:bypassPermissions')!;
      expect(bypassOff.disabled).toBe(true);
      expect(bypassOff.meta).toMatch(/Enable in Settings/);
      const cycle = off.find((c) => c.id === 'cycle-permission-mode')!;
      expect(cycle.label).toBe('Cycle permission mode');
      // ⇧Tab is composer-scoped (not a global shortcut), so the palette command carries no key glyph.
      expect(cycle.shortcut).toBeUndefined();
      // with the opt-in on, bypass becomes selectable
      expect(build(true).find((c) => c.id === 'set-permission-mode:bypassPermissions')!.disabled).toBeFalsy();
    } finally {
      useAppStore.setState({ settings: current });
    }
  });

  it('effort commands offer the levels and Default, then an ultracode toggle that never moves the level', async () => {
    const summary = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-carer-home')!;
    const base = {
      route: { name: 'session' as const, conversationId: 'conv-carer-home', tab: 'chat' as const },
      summary,
      projects: useProjectsStore.getState().projects,
      accounts: useAccountsStore.getState().accounts,
      usage: useUsageStore.getState().states,
      theme: 'dark' as const,
    };
    const all = buildCommands(base);
    const effort = all.filter((c) => c.id.startsWith('set-effort:'));
    expect(effort.map((c) => c.id)).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'default'].map((x) => `set-effort:${x}`));
    expect(all.map((c) => c.id)).not.toContain('set-effort:ultracode');
    const toggle = all.find((c) => c.id === 'toggle-ultracode')!;
    expect(toggle.label).toBe('Turn ultracode on');
    expect(toggle.disabled).toBeFalsy();
    expect(toggle.meta).toBe('Workflow orchestration at any effort level');

    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    await act(async () => {
      await toggle.run();
      await flush(2);
    });
    expect(setUltracode).toHaveBeenCalledWith('conv-carer-home', true);
    expect(setEffort).not.toHaveBeenCalled();   // the level is not touched

    await act(async () => {
      await effort.find((c) => c.id === 'set-effort:low')!.run();
      await flush(2);
    });
    expect(setEffort).toHaveBeenCalledWith('conv-carer-home', 'low');
    expect(setUltracode).toHaveBeenCalledTimes(1);   // a level never touches ultracode
  });

  it('ultracode toggle: reads "Turn ultracode off" when it is on, and is disabled off an xhigh-capable model', () => {
    const summary = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-carer-home')!;
    const accounts = useAccountsStore.getState().accounts;
    const accountId = summary.live?.accountId ?? summary.accountId;
    const base = {
      route: { name: 'session' as const, conversationId: 'conv-carer-home', tab: 'chat' as const },
      projects: useProjectsStore.getState().projects,
      usage: useUsageStore.getState().states,
      theme: 'dark' as const,
    };
    const on = buildCommands({
      ...base, accounts,
      summary: { ...summary, conversation: { ...summary.conversation, effort: 'high', ultracode: true } },
    });
    expect(on.find((c) => c.id === 'toggle-ultracode')!.label).toBe('Turn ultracode off');
    expect(on.find((c) => c.id === 'set-effort:high')!.meta).toBe('Current effort');

    // A model whose levels stop at high cannot carry ultracode: the toggle stays listed, disabled, with the reason.
    const base3 = buildCommands({
      ...base,
      accounts: accounts.map((a) => (a.id === accountId
        ? { ...a, models: [{ value: 'base-model', displayName: 'Base', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] as const }] }
        : a)),
      summary: { ...summary, conversation: { ...summary.conversation, model: 'base-model', ultracode: true } },
    });
    const toggle = base3.find((c) => c.id === 'toggle-ultracode')!;
    expect(toggle.disabled).toBe(true);
    expect(toggle.label).toBe('Turn ultracode on');
    expect(toggle.meta).toBe('Needs an xhigh-capable model');
    expect(base3.find((c) => c.id === 'set-effort:xhigh')!.disabled).toBe(true);
  });

  it('outside a session the session commands disappear and "Set default account" opens the switcher', () => {
    const state = {
      route: { name: 'home' as const },
      projects: useProjectsStore.getState().projects,
      accounts: useAccountsStore.getState().accounts,
      usage: useUsageStore.getState().states,
      theme: 'dark' as const,
    };
    const ids = buildCommands(state).map((c) => c.id);
    expect(ids).not.toContain('switch-account');
    expect(ids).not.toContain('open-terminal');
    expect(ids).toContain('default-account');
    expect(ids).toContain('new-session');
    expect(buildCommands({ ...state, projects: [] }).map((c) => c.id)).not.toContain('new-session');
  });
});
