// @vitest-environment jsdom
// Handoff (DESIGN §6.3): mode recommendation, cross-org checkbox gating, summary edits and included items passed to continueOn,
// regenerate on the target account, blockers.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandoffPreview } from '@shared/models';
import {
  crossProviderModelLine, GROK_SESSIONS_UNAVAILABLE, handoffModeUnavailableReason, regenerateUnavailableReason,
} from '@shared/providers';
import { HandoffView, handoffWarnings } from '../../../../src/renderer/src/components/handoff/HandoffView';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { api } from '../../../../src/renderer/src/lib/api';
import {
  continueBlocker, continueOptions, countWords, draftPackage, regenerateBlocker, requiresCrossOrgAck, useHandoffStore, type HandoffDraft,
} from '../../../../src/renderer/src/state/handoffStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { account, flush, installDomPolyfills, limitedUsage, loadMockStores } from './helpers';

const CONV = 'conv-carer-home';

function preview(o: Partial<HandoffPreview> = {}): HandoffPreview {
  return {
    fromAccountId: 'acc-claude-work', toAccountId: 'acc-claude', crossesOrgBoundary: true, blockedByProjectPolicy: false, modelAvailable: true,
    contextTokens: 38_400, configDiffs: [], warnings: [], mcpBefore: ['linear', 'github', 'sentry'], mcpAfter: ['linear', 'github'],
    recommendedMode: 'full_history',
    package: {
      items: [
        { key: 'objective', label: 'Current objective', detail: 'Fix carer home header overlap', included: true },
        { key: 'conversation', label: 'Conversation summary', detail: '14 messages → 280 words', included: true },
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

describe('handoff draft helpers (pure)', () => {
  const base = (o: Partial<HandoffDraft> = {}): HandoffDraft => {
    const p = preview();
    return {
      conversationId: CONV, toAccountId: 'acc-claude', status: 'ready', preview: p, mode: 'summary', modeTouched: true,
      included: { objective: true, conversation: true, files: false, working_tree: true, decisions: true, tasks: true },
      sections: { ...p.package.sections, next: 'Ship it today.' }, sectionsEdited: true, generatedBy: 'local', generatedAt: 1,
      regenerating: false, acknowledgeCrossOrg: false, contextOpen: true, submit: 'idle', ...o,
    };
  };

  it('continueOptions: the (edited) package only for summary mode, acknowledgement only when given', () => {
    const summary = continueOptions(base({ acknowledgeCrossOrg: true }));
    expect(summary.mode).toBe('summary');
    expect(summary.acknowledgeCrossOrg).toBe(true);
    expect(summary.package?.sections.next).toBe('Ship it today.');
    expect(summary.package?.items.find((i) => i.key === 'files')?.included).toBe(false);
    expect(summary.package?.wordCount).toBe(countWords(summary.package!.sections));
    expect(continueOptions(base({ mode: 'full_history' }))).toEqual({ mode: 'full_history' });
    expect(continueOptions(base({ mode: 'clean', acknowledgeCrossOrg: true }))).toEqual({ mode: 'clean', acknowledgeCrossOrg: true });
    expect(draftPackage({ ...base(), preview: undefined })).toBeUndefined();
  });

  it('requiresCrossOrgAck follows the preview and the confirmCrossOrgSwitch setting', () => {
    expect(requiresCrossOrgAck(preview(), { confirmCrossOrgSwitch: true })).toBe(true);
    expect(requiresCrossOrgAck(preview(), { confirmCrossOrgSwitch: false })).toBe(false);
    expect(requiresCrossOrgAck(preview({ crossesOrgBoundary: false }), undefined)).toBe(false);
    expect(requiresCrossOrgAck(preview(), undefined)).toBe(true);
  });

  it('continueBlocker: policy, disconnected, limited, same account, then the acknowledgement', () => {
    const target = account('acc-claude', 'claude');
    const settings = { confirmCrossOrgSwitch: true };
    const now = 1_800_000_000_000;
    expect(continueBlocker(base({ status: 'loading' }), { target, settings })).toMatch(/Loading/);
    expect(continueBlocker(base({ preview: preview({ blockedByProjectPolicy: true }) }), { target, settings })).toBe("claude isn't allowed in this project");
    expect(continueBlocker(base(), { target: { ...target, status: 'needs_signin' }, settings })).toBe('claude needs to be connected again');
    expect(continueBlocker(base(), { target, targetUsage: limitedUsage('acc-claude', now), settings, now })).toMatch(/^claude is limited · resets /);
    expect(continueBlocker(base({ preview: preview({ fromAccountId: 'acc-claude' }) }), { target, settings })).toBe('This session already runs on claude');
    expect(continueBlocker(base(), { target, settings })).toBe('Confirm the organisation notice to continue');
    expect(continueBlocker(base({ acknowledgeCrossOrg: true }), { target, settings })).toBeNull();
    expect(continueBlocker(base(), { target, settings: { confirmCrossOrgSwitch: false } })).toBeNull();
  });

  it('a Grok target or source blocks Continue and Regenerate while the Mac runs no Grok sessions (ARCHITECTURE §2e), before the acknowledgement', () => {
    const settings = { confirmCrossOrgSwitch: true };
    const grok = account('acc-claude', 'grok-team', { provider: 'grok' });
    const claude = account('acc-claude', 'claude');
    const source = account('acc-claude-work', 'claude-work');
    expect(continueBlocker(base({ acknowledgeCrossOrg: true }), { target: grok, settings })).toBe(GROK_SESSIONS_UNAVAILABLE);
    expect(continueBlocker(base(), { target: claude, source: { ...source, provider: 'grok' }, settings })).toBe(GROK_SESSIONS_UNAVAILABLE);
    expect(continueBlocker(base({ acknowledgeCrossOrg: true }), { target: claude, source, settings })).toBeNull();
    expect(regenerateBlocker(grok, undefined)).toBe(GROK_SESSIONS_UNAVAILABLE);
    expect(regenerateBlocker(claude, undefined, undefined, { source: { ...source, provider: 'grok' } })).toBe(GROK_SESSIONS_UNAVAILABLE);
    expect(regenerateBlocker(claude, undefined, undefined, { source })).toBeNull();
  });
});

/** The warnings SessionManager.switchPreview produces for claude-work -> claude (disconnected, limited, crossing, large context). */
const MAIN_WARNINGS: Pick<HandoffPreview, 'warnings' | 'warningKinds'> = {
  warnings: [
    'claude needs to be connected again',
    'claude reached its session limit · resets in 2h',
    "This conversation's history is sent to claude (personal account)",
    'Large context (about 142k tokens): the first reply on claude rebuilds it',
  ],
  warningKinds: ['disconnected', 'limited', 'cross_org', 'large_context'],
};

describe('a handoff across providers (pure; ARCHITECTURE §2e, §5.16)', () => {
  const settings = { confirmCrossOrgSwitch: true };
  const grok = account('acc-grok', 'grok-team', { provider: 'grok' });
  const claude = account('acc-claude', 'claude');
  const fullHistory = handoffModeUnavailableReason('full_history', 'claude', 'grok', 'grok-team')!;
  const toGrok = preview({
    toAccountId: 'acc-grok', crossesProvider: true, modelAvailable: false, recommendedMode: 'summary', mcpBefore: [], mcpAfter: [],
    unavailableModes: { full_history: fullHistory }, regenerateUnavailable: regenerateUnavailableReason('grok', 'grok-team'),
  });
  const draft = (o: Partial<HandoffDraft> = {}): HandoffDraft => ({
    conversationId: CONV, toAccountId: 'acc-grok', status: 'ready', preview: toGrok, mode: 'summary', modeTouched: false,
    included: { objective: true, conversation: true, files: true, working_tree: true, decisions: true, tasks: true },
    sections: toGrok.package.sections, sectionsEdited: false, generatedBy: 'local', generatedAt: 1, regenerating: false,
    acknowledgeCrossOrg: false, contextOpen: true, submit: 'idle', ...o,
  });

  it('full history is a blocker with its reason (the preview\'s, else the shared rule); a summary needs only the provider notice', () => {
    const o = { target: grok, source: claude, grokSessions: true, settings };
    expect(continueBlocker(draft({ mode: 'full_history', acknowledgeCrossOrg: true }), o)).toBe(fullHistory);
    // A preview without unavailableModes (an older Mac never offers Grok; a stale one) falls back to handoffModes.
    expect(continueBlocker(draft({ mode: 'full_history', acknowledgeCrossOrg: true, preview: preview({ toAccountId: 'acc-grok' }) }), o)).toBe(fullHistory);
    expect(continueBlocker(draft(), o)).toBe('Confirm the provider notice to continue');
    expect(continueBlocker(draft({ acknowledgeCrossOrg: true }), o)).toBeNull();
    expect(continueBlocker(draft({ mode: 'clean', acknowledgeCrossOrg: true }), o)).toBeNull();
  });

  it('the provider acknowledgement is required even with the organisation confirmation off', () => {
    expect(requiresCrossOrgAck(toGrok, { confirmCrossOrgSwitch: false })).toBe(true);
    expect(requiresCrossOrgAck({ ...toGrok, crossesOrgBoundary: false }, { confirmCrossOrgSwitch: false })).toBe(true);
    expect(continueBlocker(draft(), { target: grok, source: claude, grokSessions: true, settings: { confirmCrossOrgSwitch: false } }))
      .toBe('Confirm the provider notice to continue');
  });

  it('Regenerate: never on a Grok target (with why); a Grok session\'s summary may be rewritten by a Claude target, after the notice', () => {
    expect(regenerateBlocker(grok, undefined, undefined, { source: claude, grokSessions: true })).toBe(regenerateUnavailableReason('grok', 'grok-team'));
    expect(regenerateBlocker(grok, undefined, undefined, { source: claude, grokSessions: true, unavailable: 'from the preview' })).toBe('from the preview');
    const grokSource = account('acc-grok', 'grok-team', { provider: 'grok' });
    expect(regenerateBlocker(claude, undefined, undefined, { source: grokSource, grokSessions: true })).toBeNull();
    expect(regenerateBlocker(claude, undefined, undefined, { source: grokSource, grokSessions: true, crossOrg: true }))
      .toBe('Confirm the provider notice below first: regenerating sends this conversation to claude');
  });
});

describe('handoffWarnings (pure)', () => {
  const target = account('acc-claude', 'claude');
  const ctx = { target, banner: null, crossOrgNotice: true, modelRow: false } as const;

  it('skips what a banner or the organisation notice already says, and large context outside full history', () => {
    expect(handoffWarnings(MAIN_WARNINGS, { ...ctx, mode: 'full_history', banner: 'disconnected' })).toEqual([
      'claude reached its session limit · resets in 2h',
      'Large context (about 142k tokens): the first reply on claude rebuilds it',
    ]);
    expect(handoffWarnings(MAIN_WARNINGS, { ...ctx, mode: 'clean', banner: 'limited' })).toEqual(['claude needs to be connected again']);
    expect(handoffWarnings(MAIN_WARNINGS, { ...ctx, mode: 'summary', banner: 'limited' })).toEqual(['claude needs to be connected again']);
  });

  it('without the organisation notice the crossing is worded for the mode, never "history is sent" when starting clean', () => {
    const cross = { warnings: [MAIN_WARNINGS.warnings[2]!], warningKinds: ['cross_org' as const] };
    const off = { ...ctx, crossOrgNotice: false };
    expect(handoffWarnings(cross, { ...off, mode: 'clean' })).toEqual(['This session continues under claude (personal account); no conversation history is sent']);
    expect(handoffWarnings(cross, { ...off, mode: 'summary' })).toEqual(['The handoff summary is sent to claude (personal account)']);
    expect(handoffWarnings(cross, { ...off, mode: 'full_history' })).toEqual(["This conversation's history is sent to claude (personal account)"]);
  });

  it('drops the model warning for the screen\'s own model row; warnings without kinds are all kept', () => {
    const model = { warnings: ['opus may not be available on claude'], warningKinds: ['model' as const] };
    expect(handoffWarnings(model, { ...ctx, mode: 'full_history', modelRow: true })).toEqual([]);
    expect(handoffWarnings(model, { ...ctx, mode: 'full_history' })).toEqual(['opus may not be available on claude']);
    expect(handoffWarnings({ warnings: ['w', 'w', 'opus may not be available on claude'] }, { ...ctx, mode: 'clean', modelRow: true, model: 'opus' })).toEqual(['w']);
  });
});

describe('handoff store + HandoffView (mock backend)', () => {
  let disconnect: () => void;
  beforeAll(async () => {
    installDomPolyfills();
    disconnect = await loadMockStores();
  });
  afterAll(() => disconnect());
  beforeEach(() => {
    window.location.hash = `#/s/${CONV}/handoff/acc-claude`;
    useHandoffStore.setState({ draft: null, modeRequests: {} });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('selects the recommended mode: full history below 100k tokens, summary at or above; a user pick or palette request wins', async () => {
    await useHandoffStore.getState().open(CONV, 'acc-claude');
    expect(useHandoffStore.getState().draft).toMatchObject({ status: 'ready', mode: 'full_history' });

    vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(preview({ contextTokens: 142_000, recommendedMode: 'summary' }));
    await useHandoffStore.getState().open(CONV, 'acc-claude');
    expect(useHandoffStore.getState().draft?.mode).toBe('summary');

    useHandoffStore.getState().setMode('clean');
    await useHandoffStore.getState().reload();
    expect(useHandoffStore.getState().draft?.mode).toBe('clean');

    useHandoffStore.getState().requestMode(CONV, 'clean');
    await useHandoffStore.getState().open(CONV, 'acc-claude');
    expect(useHandoffStore.getState().draft?.mode).toBe('clean');
    expect(useHandoffStore.getState().modeRequests).toEqual({});
  });

  it('shows the Recommended badge on the recommended option and the MCP change line', async () => {
    vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(preview({ contextTokens: 142_000, recommendedMode: 'summary' }));
    render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
    await act(async () => {
      await flush(4);
    });
    const summaryCard = screen.getByRole('radio', { name: /Continue with summary/ });
    expect(summaryCard.getAttribute('aria-checked')).toBe('true');
    expect(within(summaryCard).getByText('Recommended')).toBeTruthy();
    expect(within(screen.getByRole('radio', { name: /Continue with full history/ })).queryByText('Recommended')).toBeNull();
    expect(screen.getByRole('radio', { name: /Continue with full history/ }).textContent).toContain('~142k tokens of context are rebuilt on claude');
    expect(screen.getByTestId('handoff-mcp').textContent).toContain('MCP servers change with the account');
    expect(screen.getByTestId('handoff-mcp').textContent).toContain('linear · github · sentry');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Continue this session with claude');
  });

  it('gates Continue on the cross-org checkbox, then passes the edited summary and included items to continueOn', async () => {
    const continueOn = vi.spyOn(api.conversations, 'continueOn').mockResolvedValue(undefined);
    render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
    await act(async () => {
      await flush(4);
    });
    // claude-work (Acme Ltd) -> claude (personal) crosses an organisation boundary.
    const cont = screen.getByTestId('handoff-continue') as HTMLButtonElement;
    expect(cont.disabled).toBe(true);
    const blockerEl = screen.getByTestId('handoff-blocker');
    expect(blockerEl.textContent).toBe('Confirm the organisation notice to continue');
    // Shown at every width (no lg-only class), and a link to the notice below the fold: it focuses the checkbox.
    expect(blockerEl.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(blockerEl.tagName).toBe('BUTTON');
    fireEvent.click(blockerEl);
    expect(document.activeElement).toBe(within(screen.getByTestId('handoff-cross-org')).getByRole('checkbox'));

    fireEvent.click(screen.getByRole('radio', { name: /Continue with summary/ }));
    await flush();
    // Edit NEXT, drop "Files referenced".
    const next = screen.getByLabelText('NEXT') as HTMLTextAreaElement;
    fireEvent.change(next, { target: { value: 'Verify the layout at 780px, then commit.' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Files referenced/ }));
    expect(screen.getByTestId('handoff-included-count').textContent).toBe('5 of 6 included');

    // ↵ while blocked does nothing.
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(continueOn).not.toHaveBeenCalled();

    const notice = within(screen.getByTestId('handoff-cross-org')).getByRole('checkbox');
    fireEvent.click(notice);
    await flush();
    expect(cont.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(cont);
      await flush(4);
    });
    expect(continueOn).toHaveBeenCalledOnce();
    const [id, to, opts] = continueOn.mock.calls[0]!;
    expect(id).toBe(CONV);
    expect(to).toBe('acc-claude');
    expect(opts.mode).toBe('summary');
    expect(opts.acknowledgeCrossOrg).toBe(true);
    expect(opts.package?.sections.next).toBe('Verify the layout at 780px, then commit.');
    expect(opts.package?.items.find((i) => i.key === 'files')?.included).toBe(false);
    expect(opts.package?.items.filter((i) => i.included)).toHaveLength(5);
    // Success routes back to the session.
    expect(window.location.hash).toBe(`#/s/${CONV}`);
  });

  it('keeps the draft and shows the error when continueOn rejects', async () => {
    vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(preview({ crossesOrgBoundary: false }));
    vi.spyOn(api.conversations, 'continueOn').mockRejectedValue(new Error('claude-work is still running a turn'));
    render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
    await act(async () => {
      await flush(4);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('handoff-continue'));
      await flush(4);
    });
    expect(screen.getByRole('alert').textContent).toContain('claude-work is still running a turn');
    expect(useHandoffStore.getState().draft?.submit).toBe('error');
    expect(window.location.hash).toBe(`#/s/${CONV}/handoff/acc-claude`);
  });

  it('Regenerate asks the target account and replaces the sections (Undo restores them); a limited target blocks it', async () => {
    const regenerate = vi.spyOn(api.conversations, 'regenerateHandoffSummary').mockResolvedValue({
      ...preview().package,
      sections: { project: 'p', objective: 'o', decisions: 'rewritten by claude', next: 'n' },
      generatedBy: 'claude',
      generatedAt: 2,
    });
    vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(preview({ recommendedMode: 'summary' }));
    render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
    await act(async () => {
      await flush(4);
    });
    // the request carries a conversation excerpt: an organisation crossing needs the acknowledgement first (§0 rule 7)
    const regen = screen.getByRole('button', { name: 'Regenerate' }) as HTMLButtonElement;
    expect(regen.disabled).toBe(true);
    // A disabled button shows no tooltip: the note it is described by says why, and points at the notice.
    const note = document.getElementById(regen.getAttribute('aria-describedby')!)!;
    expect(note).toBe(screen.getByTestId('handoff-regen-note'));
    expect(note.textContent).toContain('Regenerate is unavailable. Confirm the organisation notice below first: regenerating sends this conversation to claude.');
    act(() => useHandoffStore.getState().setAcknowledge(true));
    expect(screen.getByTestId('handoff-regen-note').textContent).toContain("uses one short request from claude's allowance");
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
      await flush(4);
    });
    expect(regenerate).toHaveBeenCalledWith(CONV, 'acc-claude', { acknowledgeCrossOrg: true });
    expect((screen.getByLabelText('DECISIONS') as HTMLTextAreaElement).value).toBe('rewritten by claude');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect((screen.getByLabelText('DECISIONS') as HTMLTextAreaElement).value).toBe('Avatar extracted.');

    act(() => {
      useUsageStore.setState({ states: { ...useUsageStore.getState().states, 'acc-claude': limitedUsage('acc-claude', Date.now()) } });
    });
    expect((screen.getByRole('button', { name: 'Regenerate' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('handoff-continue') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      await useUsageStore.getState().load();
    });
  });

  it('keyboard: ⌘↵ continues even from a checkbox, esc goes back to the session', async () => {
    const continueOn = vi.spyOn(api.conversations, 'continueOn').mockResolvedValue(undefined);
    render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
    await act(async () => {
      await flush(4);
    });
    const notice = within(screen.getByTestId('handoff-cross-org')).getByRole('checkbox');
    fireEvent.click(notice);
    await flush();
    // Radix prevents a plain ↵ on checkboxes: nothing happens.
    fireEvent.keyDown(notice, { key: 'Enter' });
    expect(continueOn).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(notice, { key: 'Enter', metaKey: true });
      await flush(4);
    });
    expect(continueOn).toHaveBeenCalledWith(CONV, 'acc-claude', { mode: 'full_history', acknowledgeCrossOrg: true });
    expect(window.location.hash).toBe(`#/s/${CONV}`);

    cleanup();
    window.location.hash = `#/s/${CONV}/handoff/acc-claude`;
    render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
    await act(async () => {
      await flush(4);
    });
    fireEvent.keyDown(screen.getByLabelText('How to continue'), { key: 'Escape' });
    await flush();
    expect(window.location.hash).toBe(`#/s/${CONV}`);
  });

  it('start clean across organisations: no "history is sent" row, and the organisation is named once (the notice)', async () => {
    vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(preview({
      warnings: [MAIN_WARNINGS.warnings[2]!], warningKinds: ['cross_org'],
    }));
    render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
    await act(async () => {
      await flush(4);
    });
    fireEvent.click(screen.getByRole('radio', { name: /Start clean/ }));
    await flush();
    const view = screen.getByTestId('handoff-view');
    expect(view.textContent).not.toMatch(/history is sent/);
    const naming = [...view.querySelectorAll('*')].filter((el) => el.childElementCount === 0 && /personal account/.test(el.textContent ?? ''));
    expect(naming).toHaveLength(1);
    expect(screen.getByTestId('handoff-cross-org').contains(naming[0]!)).toBe(true);
    expect(naming[0]!.textContent).toBe('I understand this session continues under claude (personal account)');
  });

  it('a disconnected target shows its banner and no second warning row saying the same', async () => {
    const accounts = useAccountsStore.getState().accounts;
    useAccountsStore.setState({ accounts: accounts.map((a) => (a.id === 'acc-claude' ? { ...a, status: 'needs_signin' } : a)) });
    try {
      vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(preview({
        crossesOrgBoundary: false, warnings: ['claude needs to be connected again'], warningKinds: ['disconnected'],
      }));
      render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
      await act(async () => {
        await flush(4);
      });
      // The banner, plus the footer's reason for the disabled Continue; no warning row.
      const mentions = screen.getAllByText('claude needs to be connected again');
      expect(mentions.filter((el) => !screen.getByTestId('handoff-blocker').contains(el))).toHaveLength(1);
      expect(screen.queryByRole('region', { name: 'What changes on claude' })).toBeNull();
    } finally {
      useAccountsStore.setState({ accounts });
    }
  });

  describe('a Grok target (ARCHITECTURE §2e, DESIGN §6.3)', () => {
    const grok = account('acc-grok', 'grok-team', { provider: 'grok', identity: { email: 'alex@example.com' } });
    const fullHistory = handoffModeUnavailableReason('full_history', 'claude', 'grok', 'grok-team')!;
    const toGrok = preview({
      toAccountId: 'acc-grok', crossesProvider: true, modelAvailable: false, recommendedMode: 'summary', mcpBefore: [], mcpAfter: [],
      unavailableModes: { full_history: fullHistory }, regenerateUnavailable: regenerateUnavailableReason('grok', 'grok-team'),
      warnings: ["This conversation's history is sent to xAI", crossProviderModelLine('grok', 'grok-team')], warningKinds: ['cross_org', 'model'],
    });
    let restore: () => void;
    beforeEach(() => {
      const accounts = useAccountsStore.getState().accounts;
      const info = useAppStore.getState().appInfo!;
      useAccountsStore.setState({ accounts: [...accounts, grok] });
      useAppStore.setState({ appInfo: { ...info, grokBinary: { path: '/Users/alex/.local/bin/grok', version: '1.0.62', source: 'system' } } });
      window.location.hash = `#/s/${CONV}/handoff/acc-grok`;
      restore = () => {
        useAccountsStore.setState({ accounts });
        useAppStore.setState({ appInfo: info });
      };
    });
    afterEach(() => restore());

    it('Full history is disabled with its reason, summary is the default, Regenerate says why not, and the notice names xAI', async () => {
      vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(toGrok);
      const continueOn = vi.spyOn(api.conversations, 'continueOn').mockResolvedValue(undefined);
      useHandoffStore.getState().requestMode(CONV, 'full_history');   // a stale request is clamped like the default
      render(<HandoffView conversationId={CONV} toAccountId="acc-grok" />);
      await act(async () => {
        await flush(4);
      });
      const full = screen.getByRole('radio', { name: /Continue with full history/ }) as HTMLButtonElement;
      expect(full.disabled).toBe(true);
      expect(full.textContent).toContain(fullHistory);
      expect(full.getAttribute('title')).toBe(fullHistory);
      const summary = screen.getByRole('radio', { name: /Continue with summary/ });
      expect(summary.getAttribute('aria-checked')).toBe('true');
      expect(summary.textContent).toContain('Start a fresh Grok session');
      act(() => useHandoffStore.getState().setMode('full_history'));
      expect(useHandoffStore.getState().draft?.mode).toBe('summary');

      const regen = screen.getByRole('button', { name: 'Regenerate' }) as HTMLButtonElement;
      expect(regen.disabled).toBe(true);
      expect(screen.getByTestId('handoff-regen-note').textContent).toContain(`Regenerate is unavailable. ${regenerateUnavailableReason('grok', 'grok-team')}.`);
      expect(screen.getByText(`${crossProviderModelLine('grok', 'grok-team')}.`)).toBeTruthy();   // the model row, said once
      expect(screen.queryByTestId('handoff-mcp')).toBeNull();   // a Grok home is no Claude profile: no MCP line

      const notice = screen.getByTestId('handoff-cross-org');
      expect(notice.textContent).toContain('I understand the handoff summary is sent to xAI');
      expect(notice.textContent).toContain('claude-work runs Claude and grok-team runs Grok, at xAI. Required before continuing.');
      expect(screen.getByTestId('handoff-blocker').textContent).toBe('Confirm the provider notice to continue');
      fireEvent.click(within(notice).getByRole('checkbox'));
      await flush();
      const cont = screen.getByTestId('handoff-continue') as HTMLButtonElement;
      expect(cont.disabled).toBe(false);
      await act(async () => {
        fireEvent.click(cont);
        await flush(4);
      });
      expect(continueOn).toHaveBeenCalledOnce();
      expect(continueOn.mock.calls[0]![2]).toMatchObject({ mode: 'summary', acknowledgeCrossOrg: true });
    });

    it('start clean says Grok starts without the conversation, and the notice says the session continues under xAI', async () => {
      vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(toGrok);
      render(<HandoffView conversationId={CONV} toAccountId="acc-grok" />);
      await act(async () => {
        await flush(4);
      });
      fireEvent.click(screen.getByRole('radio', { name: /Start clean/ }));
      await flush();
      expect(screen.getByTestId('handoff-compact-context').textContent).toContain('Grok starts without the previous conversation.');
      expect(screen.getByTestId('handoff-cross-org').textContent).toContain('I understand this session continues under xAI');
    });
  });

  it('project policy blocks the target', async () => {
    vi.spyOn(api.conversations, 'handoffPreview').mockResolvedValue(preview({ blockedByProjectPolicy: true, crossesOrgBoundary: false }));
    render(<HandoffView conversationId={CONV} toAccountId="acc-claude" />);
    await act(async () => {
      await flush(4);
    });
    expect(screen.getByText("claude isn't allowed in Harbor")).toBeTruthy();
    expect((screen.getByTestId('handoff-continue') as HTMLButtonElement).disabled).toBe(true);
  });
});
