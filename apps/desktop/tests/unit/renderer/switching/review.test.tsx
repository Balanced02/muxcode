// @vitest-environment jsdom
// Adversarial review of renderer-switching: keyboard and focus leaks between the modals and the handoff screen, double submits,
// client-side policy / cross-org enforcement, regenerate failures, and Mission Control at 0 and 100 sessions.
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandoffPackage, HandoffPreview, MissionStatus, Project, SessionSummary } from '@shared/models';
import { HandoffView } from '../../../../src/renderer/src/components/handoff/HandoffView';
import { MissionControlView } from '../../../../src/renderer/src/components/mission/MissionControlView';
import { groupMission, missionCounts } from '../../../../src/renderer/src/components/mission/missionModel';
import { CommandPalette } from '../../../../src/renderer/src/components/palette/CommandPalette';
import { foldCase, fuzzyScore } from '../../../../src/renderer/src/components/palette/fuzzy';
import { AccountSwitcher } from '../../../../src/renderer/src/components/switcher/AccountSwitcher';
import { accountInfo } from '../../../../src/renderer/src/components/switcher/switcherInfo';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { sectionInclusion, useHandoffStore } from '../../../../src/renderer/src/state/handoffStore';
import { PALETTE_RECENT_KEY, flattenSections, rankCommands, usePaletteStore } from '../../../../src/renderer/src/state/paletteStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { switcherRows, useSwitcherStore } from '../../../../src/renderer/src/state/switcherStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { account, flush, installDomPolyfills, limitedUsage, loadMockStores, project, summary } from './helpers';

const CONV = 'conv-carer-home';
const HARBOR = 'proj-harbor';

function preview(o: Partial<HandoffPreview> = {}): HandoffPreview {
  return {
    fromAccountId: 'acc-claude-work', toAccountId: 'acc-claude', crossesOrgBoundary: false, blockedByProjectPolicy: false, modelAvailable: true,
    contextTokens: 38_400, configDiffs: ['MCP servers: linear, github → linear', 'MCP servers: linear, github → linear'], warnings: ['w', 'w'],
    mcpBefore: ['linear', 'github'], mcpAfter: ['linear'], recommendedMode: 'summary',
    package: {
      items: [
        { key: 'objective', label: 'Current objective', detail: 'Fix the header', included: true },
        { key: 'conversation', label: 'Conversation summary', detail: '14 messages → 11 words', included: true },
        { key: 'files', label: 'Files referenced', detail: '6 files', included: true },
        { key: 'working_tree', label: 'Working tree state', detail: '6 changed · feature/carer-home', included: true },
        { key: 'decisions', label: 'Recent decisions', detail: '4 entries', included: true },
        { key: 'tasks', label: 'Pending tasks', detail: '2 open', included: true },
      ],
      sections: { project: 'harbor — Branch feature/carer-home.', objective: 'Fix the header.', decisions: 'Avatar extracted.', next: 'Update snapshot tests.' },
      wordCount: 11, messageCount: 14, generatedBy: 'local', generatedAt: 1,
    },
    ...o,
  };
}

const regenerated = (decisions: string, generatedAt: number): HandoffPackage => ({
  ...preview().package, sections: { ...preview().package.sections, decisions }, generatedBy: 'claude', generatedAt,
});

/** A promise the test settles by hand (an in-flight IPC call). */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let disconnect: () => void;
let harborBefore: Project | undefined;
beforeAll(async () => {
  installDomPolyfills();
  disconnect = await loadMockStores();
  harborBefore = useProjectsStore.getState().projects.find((p) => p.id === HARBOR);
});
afterAll(() => disconnect());
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
  useHandoffStore.setState({ draft: null, modeRequests: {} });
  const store = useProjectsStore.getState();
  if (harborBefore) store.applyProjects(store.projects.map((p) => (p.id === HARBOR ? harborBefore! : p)));
  await act(async () => {
    await useUsageStore.getState().load();
  });
  useUsageStore.setState({ ranks: {} });
});

const setHarborPolicy = (allowedAccountIds: string[] | undefined) => {
  const store = useProjectsStore.getState();
  store.applyProjects(store.projects.map((p) => (p.id === HARBOR ? { ...p, allowedAccountIds } : p)));
};

// ---- account switcher -------------------------------------------------------------------------------------------------

describe('AccountSwitcher: keyboard, focus, policy, double saves', () => {
  beforeEach(() => {
    window.location.hash = `#/s/${CONV}`;
    useProjectsStore.getState().select({ conversationId: CONV });
    useSwitcherStore.setState({ scope: 'session', query: '', renamingAccountId: null, renameRequested: false });
  });

  const renderOpen = () => {
    const onOpenChange = vi.fn();
    render(<AccountSwitcher open onOpenChange={onOpenChange} conversationId={CONV} />);
    return { onOpenChange, input: screen.getByRole('combobox', { name: 'Search accounts' }) };
  };
  const option = (id: string) => document.querySelector<HTMLElement>(`[role="option"][data-account-id="${id}"]`)!;

  it('↵ and arrows on a focused "Apply to" segment belong to the segment, not the account list', async () => {
    const { onOpenChange } = renderOpen();
    await flush();
    // The recommended account (bestSwitchTarget) starts highlighted.
    expect(option('acc-claude-client').getAttribute('aria-selected')).toBe('true');
    const segment = screen.getByRole('radio', { name: 'Project default' });
    segment.focus();
    fireEvent.keyDown(segment, { key: 'Enter' });
    fireEvent.keyDown(segment, { key: 'ArrowDown' });
    await flush();
    // Before the fix ↵ here picked the highlighted account (→ handoff route) and ↓ moved the list highlight.
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(window.location.hash).toBe(`#/s/${CONV}`);
    expect(option('acc-claude-client').getAttribute('aria-selected')).toBe('true');
  });

  it('list keys are consumed (no window listener sees them) and a press on a row keeps focus in the search input', async () => {
    const { input } = renderOpen();
    await flush();
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
    const onRow = createEvent.mouseDown(option('acc-claude-ops'), { button: 0 });
    fireEvent(option('acc-claude-ops'), onRow);
    expect(onRow.defaultPrevented).toBe(true);
    const onInput = createEvent.mouseDown(input, { button: 0 });
    fireEvent(input, onInput);
    expect(onInput.defaultPrevented).toBe(false);
  });

  it('esc closes the modal when nothing is being renamed', async () => {
    const { onOpenChange, input } = renderOpen();
    await flush();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('Project default: accounts outside the project policy are not selectable (All new sessions ignores the project)', () => {
    const accounts = [account('a1', 'claude'), account('a2', 'claude-work'), account('a3', 'claude-client')];
    const rows = switcherRows({ accounts, usage: {}, scope: 'project', currentAccountId: 'a2', allowedAccountIds: ['a1', 'a2'] });
    expect(rows.map((r) => r.selectable)).toEqual([true, false, false]);
    expect(rows[2]!.disabledReason).toBe("claude-client isn't allowed in this project");
    expect(accountInfo(rows[2]!, { scope: 'project', projectName: 'Harbor' })).toMatchObject({ tone: 'warning', title: "claude-client isn't allowed in this project" });
    const global = switcherRows({ accounts, usage: {}, scope: 'global', currentAccountId: 'a2', allowedAccountIds: ['a1', 'a2'] });
    expect(global.map((r) => r.selectable)).toEqual([true, false, true]);
  });

  it('Project default: two ↵ in one tick save once', async () => {
    const pending = deferred<Project>();
    const update = vi.spyOn(api.projects, 'update').mockReturnValue(pending.promise);
    const { input } = renderOpen();
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'Project default' }));
    await flush();
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('offline'));
      await flush();
    });
    // The failure is reported and the row can be picked again.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('inline rename: ↵ while the save is in flight does not save twice', async () => {
    const pending = deferred<never>();
    const update = vi.spyOn(api.accounts, 'update').mockReturnValue(pending.promise);
    useSwitcherStore.getState().requestRename();
    renderOpen();
    await flush();
    const field = screen.getByLabelText('New alias for claude-work');
    fireEvent.change(field, { target: { value: 'claude-acme' } });
    act(() => {
      fireEvent.keyDown(field, { key: 'Enter' });
      fireEvent.keyDown(field, { key: 'Enter' });
    });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('alias taken'));
      await flush();
    });
    expect(useAccountsStore.getState().accounts.some((a) => a.alias === 'claude-acme')).toBe(false);
  });
});

// ---- handoff ----------------------------------------------------------------------------------------------------------

describe('HandoffView: double submit, leaks, client-side enforcement, regenerate', () => {
  beforeEach(() => {
    window.location.hash = `#/s/${CONV}/handoff/acc-claude`;
  });

  const renderReady = async (p: HandoffPreview = preview()) => {
    vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(p);
    render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
    await act(async () => {
      await flush(4);
    });
    return screen.getByTestId('handoff-continue') as HTMLButtonElement;
  };

  it('Continue is disabled while continueOn runs: clicks, ↵, esc and a remount send nothing more; a finished draft never resubmits', async () => {
    const pending = deferred<void>();
    const continueOn = vi.spyOn(api.conversations, 'continueOn').mockReturnValue(pending.promise);
    const cont = await renderReady();
    act(() => {
      fireEvent.click(cont);
      fireEvent.click(cont);
      fireEvent.keyDown(document.body, { key: 'Enter' });
    });
    await flush();
    expect(continueOn).toHaveBeenCalledTimes(1);
    expect(cont.disabled).toBe(true);
    expect((screen.getByRole('radio', { name: /Start clean/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(window.location.hash).toBe(`#/s/${CONV}/handoff/acc-claude`);

    // The view remounting (same route) keeps the in-flight draft instead of re-enabling Continue.
    await act(async () => {
      await useHandoffStore.getState().open(CONV, 'acc-claude');
    });
    expect(useHandoffStore.getState().draft?.submit).toBe('submitting');
    expect(await useHandoffStore.getState().submit()).toBe(false);

    await act(async () => {
      pending.resolve();
      await flush(4);
    });
    expect(window.location.hash).toBe(`#/s/${CONV}`);
    expect(useHandoffStore.getState().draft?.submit).toBe('done');
    expect(await useHandoffStore.getState().submit()).toBe(false);
    expect(continueOn).toHaveBeenCalledTimes(1);
  });

  it('↵ / ⌘↵ / esc typed outside the screen (an overlay input) do nothing; on the page ↵ continues', async () => {
    const continueOn = vi.spyOn(api.conversations, 'continueOn').mockResolvedValue(undefined);
    await renderReady();
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    try {
      fireEvent.keyDown(outside, { key: 'Enter', metaKey: true });
      fireEvent.keyDown(outside, { key: 'Enter' });
      fireEvent.keyDown(outside, { key: 'Escape' });
      await flush();
      expect(continueOn).not.toHaveBeenCalled();
      expect(window.location.hash).toBe(`#/s/${CONV}/handoff/acc-claude`);
    } finally {
      outside.remove();
    }
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Enter' });
      await flush(4);
    });
    expect(continueOn).toHaveBeenCalledOnce();
  });

  it('palette ⌘↵ over the handoff screen runs the palette command only (no continueOn)', async () => {
    const continueOn = vi.spyOn(api.conversations, 'continueOn').mockResolvedValue(undefined);
    usePaletteStore.setState({ recent: [] });
    window.localStorage.removeItem(PALETTE_RECENT_KEY);
    useUiStore.setState({ route: { name: 'handoff', conversationId: CONV, toAccountId: 'acc-claude' } });
    function PaletteOverHandoff() {
      const open = useUiStore((s) => s.paletteOpen);
      return <CommandPalette open={open} onOpenChange={(o) => useUiStore.getState().setPaletteOpen(o)} />;
    }
    const cont = await renderReady();
    expect(cont.disabled).toBe(false);
    render(<PaletteOverHandoff />);
    act(() => useUiStore.getState().setPaletteOpen(true));
    const input = screen.getByRole('combobox', { name: 'Search commands' });
    fireEvent.change(input, { target: { value: 'accounts' } });
    await flush();
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
      await flush(4);
    });
    expect(window.location.hash).toBe('#/accounts');
    expect(continueOn).not.toHaveBeenCalled();
  });

  it('the current project policy blocks Continue even when the (older) preview allowed the target', async () => {
    const continueOn = vi.spyOn(api.conversations, 'continueOn').mockResolvedValue(undefined);
    const cont = await renderReady();
    expect(cont.disabled).toBe(false);
    act(() => setHarborPolicy(['acc-claude-work', 'acc-claude-client']));
    expect(cont.disabled).toBe(true);
    expect(screen.getByTestId('handoff-blocker').textContent).toBe("claude isn't allowed in this project");
    expect(await useHandoffStore.getState().submit()).toBe(false);
    fireEvent.click(cont);
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true });
    await flush();
    expect(continueOn).not.toHaveBeenCalled();
  });

  it('the store itself refuses a cross-org continue without the acknowledgement', async () => {
    const continueOn = vi.spyOn(api.conversations, 'continueOn').mockResolvedValue(undefined);
    vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(preview({ crossesOrgBoundary: true, recommendedMode: 'full_history' }));
    await useHandoffStore.getState().open(CONV, 'acc-claude');
    expect(await useHandoffStore.getState().submit()).toBe(false);
    expect(continueOn).not.toHaveBeenCalled();
    useHandoffStore.getState().setAcknowledge(true);
    expect(await useHandoffStore.getState().submit()).toBe(true);
    expect(continueOn).toHaveBeenCalledWith(CONV, 'acc-claude', { mode: 'full_history', acknowledgeCrossOrg: true });
  });

  it('leaving the screen while continueOn runs does not pull the user back to the session', async () => {
    const pending = deferred<void>();
    vi.spyOn(api.conversations, 'continueOn').mockReturnValue(pending.promise);
    const cont = await renderReady();
    fireEvent.click(cont);
    window.location.hash = '#/mission';
    await act(async () => {
      pending.resolve();
      await flush(4);
    });
    expect(window.location.hash).toBe('#/mission');
  });

  it('Regenerate: a failure shows the error and keeps the sections; a limited target is refused without a request', async () => {
    const regenerate = vi.spyOn(api.conversations, 'regenerateHandoffSummary').mockRejectedValue(new Error('claude reached its session limit'));
    await renderReady();
    expect(screen.getByText(/uses one short request from claude's allowance/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
      await flush(4);
    });
    expect(regenerate).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert').textContent).toBe("Couldn't regenerate: claude reached its session limit");
    expect((screen.getByLabelText('DECISIONS') as HTMLTextAreaElement).value).toBe('Avatar extracted.');
    expect((screen.getByRole('button', { name: 'Regenerate' }) as HTMLButtonElement).disabled).toBe(false);

    act(() => {
      useUsageStore.setState({ states: { ...useUsageStore.getState().states, 'acc-claude': limitedUsage('acc-claude', Date.now()) } });
    });
    await act(async () => {
      await useHandoffStore.getState().regenerate();
    });
    expect(regenerate).toHaveBeenCalledOnce();
    expect(useHandoffStore.getState().draft?.regenerateError).toMatch(/claude is limited/);
  });

  it('Undo after a second regenerate restores the first rewrite, including where it came from', async () => {
    vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(preview());
    vi.spyOn(api.conversations, 'regenerateHandoffSummary')
      .mockResolvedValueOnce(regenerated('first rewrite', 10))
      .mockResolvedValueOnce(regenerated('second rewrite', 20));
    const s = useHandoffStore.getState();
    await s.open(CONV, 'acc-claude');
    await s.regenerate();
    await s.regenerate();
    expect(useHandoffStore.getState().draft).toMatchObject({ generatedBy: 'claude', generatedAt: 20 });
    s.undoRegenerate();
    expect(useHandoffStore.getState().draft).toMatchObject({ generatedBy: 'claude', generatedAt: 10, undoSections: undefined });
    expect(useHandoffStore.getState().draft?.sections.decisions).toBe('first rewrite');
  });

  it('section hints match what continueOn sends: PROJECT and NEXT are trimmed, never withheld; OBJECTIVE and DECISIONS drop', async () => {
    const all = { objective: true, conversation: true, files: true, working_tree: true, decisions: true, tasks: true };
    expect(sectionInclusion('next', { ...all, tasks: false })).toEqual({ state: 'trimmed', note: 'task list left out' });
    expect(sectionInclusion('project', { ...all, files: false, working_tree: false })).toEqual({ state: 'trimmed', note: 'file list and working tree left out' });
    expect(sectionInclusion('objective', { ...all, conversation: false })).toEqual({ state: 'trimmed', note: 'progress left out' });
    expect(sectionInclusion('objective', { ...all, objective: false }).state).toBe('dropped');
    expect(sectionInclusion('decisions', { ...all, decisions: false }).state).toBe('dropped');
    expect(sectionInclusion('decisions', all)).toEqual({ state: 'included' });

    await renderReady();
    fireEvent.click(screen.getByRole('checkbox', { name: /Pending tasks/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Recent decisions/ }));
    const section = (label: string) => document.getElementById(screen.getByText(label, { selector: 'label' }).getAttribute('for')!)!.parentElement!;
    expect(section('NEXT').getAttribute('data-inclusion')).toBe('trimmed');
    expect(section('NEXT').textContent).not.toContain('not included');
    expect(section('DECISIONS').getAttribute('data-inclusion')).toBe('dropped');
  });

  it('duplicate config diff lines and warnings render without key clashes', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderReady(preview({ recommendedMode: 'full_history' }));
    expect(screen.getAllByText('linear, github → linear')).toHaveLength(2);
    expect(errors.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false);
  });
});

// ---- palette ----------------------------------------------------------------------------------------------------------

describe('fuzzy matching: Unicode case folding and odd input', () => {
  it('a label whose lower case is longer ("İ") ranks instead of throwing', () => {
    // Before the fix `text.toLowerCase()` shifted every index after "İ" and isWordStart read past the end of the label.
    expect(() => fuzzyScore('studio', 'Open project — Lumen İnsights studio')).not.toThrow();
    expect(fuzzyScore('studio', 'Open project — Lumen İnsights studio')).toBeGreaterThan(0);
    expect(fuzzyScore('İns', 'Open project — Lumen İnsights')).toBeGreaterThan(0);
    expect(foldCase('Lumen İnsights ÄB')).toHaveLength('Lumen İnsights ÄB'.length);
    const commands = [{ id: 'open-project:p1', section: 'projects' as const, label: 'Open project — Lumen İnsights studio', meta: '~/Projects/lumen-insights' }];
    expect(flattenSections(rankCommands(commands, 'insights studio')).map((c) => c.id)).toEqual(['open-project:p1']);
  });

  it('regex characters, very long queries and blank labels never throw', () => {
    for (const q of ['(.*', '[', '\\', '💥', 'a'.repeat(500), '   ']) {
      expect(() => fuzzyScore(q, 'Switch account for this session')).not.toThrow();
      expect(() => fuzzyScore(q, '')).not.toThrow();
    }
    expect(fuzzyScore('a'.repeat(500), 'Switch account')).toBe(0);
  });
});

describe('CommandPalette: foreign keys, focus, best account', () => {
  beforeEach(() => {
    usePaletteStore.setState({ recent: [] });
    window.localStorage.removeItem(PALETTE_RECENT_KEY);
    window.location.hash = `#/s/${CONV}`;
    useUiStore.setState({ route: { name: 'session', conversationId: CONV, tab: 'chat' } });
    useProjectsStore.getState().select({ conversationId: CONV });
  });

  const renderOpen = () => {
    const onOpenChange = vi.fn();
    render(<CommandPalette open onOpenChange={onOpenChange} />);
    return { onOpenChange, input: screen.getByRole('combobox', { name: 'Search commands' }) };
  };

  it('↵ typed in another input never runs the highlighted command; a press on a row keeps the search focused', async () => {
    const { onOpenChange } = renderOpen();
    await flush();
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    try {
      fireEvent.keyDown(outside, { key: 'Enter' });
      fireEvent.keyDown(outside, { key: 'Enter', metaKey: true });
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(useUiStore.getState().switcher).toBeNull();
      expect(useUiStore.getState().newSession).toBeNull();
    } finally {
      outside.remove();
    }
    const row = screen.getAllByRole('option')[1]!;
    const down = createEvent.mouseDown(row, { button: 0 });
    fireEvent(row, down);
    expect(down.defaultPrevented).toBe(true);
  });

  it('"Continue session with another account" skips ranked accounts the project disallows or that are limited now', async () => {
    const ranked = (ids: string[]) => ids.map((accountId, i) => ({ accountId, eligible: true, headroomPct: 90 - i, score: 90 - i, reason: 'most weekly headroom' }));
    const rankFor = vi.spyOn(api.usage, 'rankFor').mockResolvedValue(ranked(['acc-claude', 'acc-claude-client']));
    setHarborPolicy(['acc-claude-work', 'acc-claude-client']);
    const first = renderOpen();
    await flush();
    fireEvent.change(first.input, { target: { value: 'continue session' } });
    await act(async () => {
      fireEvent.keyDown(first.input, { key: 'Enter' });
      await flush(5);
    });
    expect(rankFor).toHaveBeenCalled();
    expect(window.location.hash).toBe(`#/s/${CONV}/handoff/acc-claude-client`);

    cleanup();
    setHarborPolicy(undefined);
    useUsageStore.setState({ ranks: {}, states: { ...useUsageStore.getState().states, 'acc-claude': limitedUsage('acc-claude', Date.now()) } });
    window.location.hash = `#/s/${CONV}`;
    const second = renderOpen();
    await flush();
    fireEvent.change(second.input, { target: { value: 'continue session' } });
    await act(async () => {
      fireEvent.keyDown(second.input, { key: 'Enter' });
      await flush(5);
    });
    expect(window.location.hash).toBe(`#/s/${CONV}/handoff/acc-claude-client`);
  });
});

// ---- mission control --------------------------------------------------------------------------------------------------

describe('MissionControlView at 0 and 100 sessions', () => {
  const STATUSES: MissionStatus[] = ['running', 'awaiting', 'review', 'idle'];
  const bigProjects = Array.from({ length: 12 }, (_, i) => project(`p-${i}`, ['Harbor', 'Tempo', 'Lumen Studio', 'Nimbus API'][i % 4]! + (i >= 4 ? ` ${i}` : '')));
  const NOW = Date.now();
  const accountIds = ['acc-claude', 'acc-claude-work', 'acc-claude-client', 'acc-claude-ops'];
  const big: SessionSummary[] = Array.from({ length: 100 }, (_, i) =>
    summary(`big-${i}`, `p-${i % 12}`, STATUSES[i % 4]!, {
      accountId: accountIds[i % 4], updatedAt: NOW - i * 60_000, title: `Session ${i}`,
      changes: i % 3 === 0 ? { files: i % 7, additions: i, deletions: i % 5 } : undefined,
      activity: i % 4 === 0 ? { kind: 'tool', text: `bash npm test -- case-${i}`, at: NOW - 5_000 } : i % 4 === 1 ? { kind: 'question', text: 'Overwrite the file?', at: NOW } : undefined,
    }),
  );
  let saved: { summaries: SessionSummary[]; projects: Project[] };

  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('muxcode.mission.view', 'board');   // the board at 0 and 100 sessions; the inbox has its own tests
    window.location.hash = '#/mission';
    const s = useProjectsStore.getState();
    saved = { summaries: s.summaries, projects: s.projects };
  });
  afterEach(() => {
    act(() => useProjectsStore.setState({ summaries: saved.summaries, projects: saved.projects }));
  });

  it('groups 100 sessions without losing any, in every grouping and filter', () => {
    const accounts = useAccountsStore.getState().accounts;
    for (const groupBy of ['status', 'project', 'account'] as const) {
      for (const filter of ['all', ...STATUSES] as const) {
        const cols = groupMission(big, { groupBy, filter, projects: bigProjects, accounts });
        const expected = filter === 'all' ? 100 : missionCounts(big)[filter];
        expect(cols.reduce((n, c) => n + c.items.length, 0)).toBe(expected);
        expect(new Set(cols.flatMap((c) => c.items.map((s) => s.conversation.id))).size).toBe(expected);
      }
    }
  });

  it('renders a 100-session board (status and project grouping) with counts and the footer', () => {
    act(() => useProjectsStore.setState({ summaries: big, projects: bigProjects, status: { ...useProjectsStore.getState().status, summaries: 'ready' } }));
    render(<MissionControlView />);
    expect(screen.getAllByTestId('mission-card')).toHaveLength(100);
    expect(screen.getByRole('radio', { name: /^All/ }).textContent).toBe('All100');
    expect(screen.getAllByTestId('mission-column').map((c) => within(c).getAllByTestId('mission-card').length)).toEqual([25, 25, 25, 25]);
    expect(screen.getByTestId('mission-status').textContent).toContain('100 sessions across 12 projects');
    cleanup();

    window.localStorage.setItem('muxcode.mission.groupBy', 'project');
    render(<MissionControlView />);
    expect(screen.getAllByTestId('mission-column')).toHaveLength(12);
    expect(screen.getAllByTestId('mission-card')).toHaveLength(100);
    fireEvent.click(screen.getByRole('radio', { name: /^Idle/ }));
    expect(screen.getAllByTestId('mission-card')).toHaveLength(25);
  });

  it('0 sessions: the empty state offers a new session (or a project when there is none)', () => {
    act(() => useProjectsStore.setState({ summaries: [], status: { ...useProjectsStore.getState().status, summaries: 'ready' } }));
    render(<MissionControlView />);
    expect(screen.getByText('No sessions yet')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /New session/ }).at(-1)!);
    expect(useUiStore.getState().newSession).not.toBeNull();
    cleanup();
    act(() => useProjectsStore.setState({ projects: [] }));
    render(<MissionControlView />);
    fireEvent.click(screen.getByRole('button', { name: 'Add project' }));
    expect(useUiStore.getState().newWorkspaceOpen).toBe(true);
    expect(screen.getByTestId('mission-status').textContent).toContain('0 sessions across 0 projects');
  });

  it('a summaries.changed event from the backend patches the board (no manual reload)', async () => {
    render(<MissionControlView />);
    await flush();
    const before = screen.getAllByTestId('mission-card').length;
    await act(async () => {
      await api.conversations.archive('conv-onboarding-copy');
      await flush(6);
    });
    expect(screen.getAllByTestId('mission-card')).toHaveLength(before - 1);
    expect(document.querySelector('[data-conversation-id="conv-onboarding-copy"]')).toBeNull();
  });
});
