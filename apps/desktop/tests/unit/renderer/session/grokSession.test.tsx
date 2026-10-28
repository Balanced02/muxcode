// @vitest-environment jsdom
// A Grok session's controls (ARCHITECTURE §2e, DESIGN §6.22): the mode chip offers Ask and Bypass only and ⇧Tab cycles them; the
// composer speaks of Grok, takes images and leaves refused commands out of "/"; the toolbar hides the browser and turns the Agents
// tab off with its reason; the header drops "Saved locally" and shows the inherited-mode warning (grok design R1, TF 10.12); the picker
// reads agentSettings.grok and has no Ultracode; the permission card asks about Grok, offers Allow for this session for a -session
// option only, and says its deny ends the turn with the note sent next (D26, D27). Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AppSettings, Conversation, LiveSessionState, PermissionRequest, Segment, SessionSummary } from '@shared/models';
import { featureUnavailableReason } from '@shared/providers';
import { Composer } from '../../../../src/renderer/src/components/session/Composer';
import { ModeChip } from '../../../../src/renderer/src/components/session/ModeChip';
import { ModelEffortPicker } from '../../../../src/renderer/src/components/session/ModelEffortPicker';
import { PermissionCard } from '../../../../src/renderer/src/components/session/PermissionCard';
import { PermissionPrompt } from '../../../../src/renderer/src/components/session/PermissionPrompt';
import { RightPanel } from '../../../../src/renderer/src/components/panels/RightPanel';
import { buildCommands } from '../../../../src/renderer/src/components/palette/commands';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { runDefaultShortcut } from '../../../../src/renderer/src/lib/shortcuts';
import { InheritedModeChip, SessionHeader } from '../../../../src/renderer/src/components/session/SessionHeader';
import { SessionToolbar } from '../../../../src/renderer/src/components/session/SessionToolbar';
import { SessionView } from '../../../../src/renderer/src/components/session/SessionView';
import { SessionChatProvider } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { requestTitle } from '../../../../src/renderer/src/components/session/permissionDecisions';
import { api } from '../../../../src/renderer/src/lib/api';
import { MOCK_GROK_CONVERSATION_ID, MOCK_GROK_MODELS } from '../../../../src/renderer/src/mock/data';
import { createMockMux } from '../../../../src/renderer/src/mock/mockMux';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { ACCOUNTS, installDomShims, resetSessionStore } from './fixtures';

const CONV = 'conv-grok';
const TEMPO = '/Users/alex/Projects/tempo';
const SID = '00000000-0000-7000-8000-00000000b001';

const GROK: Account = {
  ...ACCOUNTS.claude, id: 'acc-grok', alias: 'grok-personal', monogram: 'GP', provider: 'grok', configDir: '/Users/alex/.grok-personal',
  origins: [{ kind: 'createdByApp' }], appOwned: true, models: MOCK_GROK_MODELS,
  flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
};
const grokSegment: Segment = {
  id: 'seg-grok-0', index: 0, provider: 'grok', accountId: GROK.id, configDir: GROK.configDir, claudeSessionId: SID, grokCwd: TEMPO,
  transcriptPath: `/Users/alex/.grok-personal/sessions/${encodeURIComponent(TEMPO)}/${SID}/updates.jsonl`, startedAt: 0,
};
const conversation = (extra: Partial<Conversation> = {}): Conversation => ({
  id: CONV, projectId: 'p-tempo', title: 'Reminder copy pass', cwd: TEMPO, createdAt: 0, updatedAt: 0, permissionMode: 'default', origin: 'app',
  model: 'opus', initialAccountId: GROK.id, segments: [grokSegment], agentSettings: { grok: { model: 'grok-4.7', effort: 'high' } }, ...extra,
});
const grokLive = (extra: Partial<LiveSessionState> = {}): LiveSessionState => ({
  conversationId: CONV, phase: 'idle', mode: 'chat', accountId: GROK.id, permissionMode: 'default', pendingPermissions: [], provider: 'grok',
  model: 'grok-4.7', ...extra,
});
const write: PermissionRequest = {
  requestId: 'acp-1-0', toolName: 'Write', toolUseId: 'call-1', title: 'Write `src/reminders/copy.ts`', denyEndsTurn: true,
  input: { file_path: `${TEMPO}/src/reminders/copy.ts`, content: 'export const a = 1;\n' },
  suggestions: [{ type: 'acpOption', optionId: 'allow-edits-session', name: 'Yes, allow all edits during this session', destination: 'session' }],
};

function seedSettings(overrides: Partial<AppSettings> = {}): void {
  useAppStore.setState({
    settings: { theme: 'dark', defaultPermissionMode: 'default', allowBypassPermissions: false, bypassConfirmed: false, ...overrides } as AppSettings,
    theme: 'dark',
  });
}

function seedGrok(o: { conversation?: Partial<Conversation>; live?: Partial<LiveSessionState> } = {}): void {
  useAccountsStore.setState({ accounts: [ACCOUNTS.claude, GROK], status: 'ready' });
  useSessionStore.setState({
    sessions: { [CONV]: { status: 'ready', items: [], index: {}, conversation: conversation(o.conversation), live: grokLive(o.live) } },
  });
}

async function openMenu(trigger: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
  });
}

beforeAll(installDomShims);
beforeEach(() => {
  resetSessionStore();
  seedSettings();
  useAppStore.setState({ notices: [] } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

const notices = () => (useAppStore.getState() as unknown as { notices: { level: string; message: string; detail?: string }[] }).notices;
const USER_ACCEPT_EDITS = "Grok also follows ~/.claude's default mode: Accept edits. MuxCode can't turn it off over ACP: change "
  + 'permissions.defaultMode ("acceptEdits") in ~/.claude/settings.json or settings.local.json.';

describe('the mode chip on a Grok session', () => {
  it('lists all six modes but offers only Ask and Bypass, the others disabled with their reason', async () => {
    seedSettings({ allowBypassPermissions: true });
    seedGrok();
    render(<ModeChip conversationId={CONV} provider="grok" />);
    await openMenu(screen.getByTestId('mode-chip'));
    const menu = await screen.findByTestId('mode-menu');
    expect(within(menu).getByTestId('mode-option-default').getAttribute('data-disabled')).toBeNull();
    expect(within(menu).getByTestId('mode-option-bypassPermissions').getAttribute('data-disabled')).toBeNull();
    const reasons = {
      acceptEdits: 'Grok over ACP has no Accept edits mode', plan: "Grok's plan mode is not supported yet",
      auto: "Grok's auto mode is not supported yet", dontAsk: "Grok over ACP has no Don't ask mode",
    } as const;
    for (const [mode, reason] of Object.entries(reasons)) {
      const row = within(menu).getByTestId(`mode-option-${mode}`);
      expect(row.getAttribute('data-disabled'), mode).not.toBeNull();
      expect(within(row).getByText(reason)).toBeTruthy();
    }
    // Ask and Bypass say they restart Grok; the cycle is the two of them.
    expect(within(within(menu).getByTestId('mode-option-default')).getByText(/Switching restarts Grok\.$/)).toBeTruthy();
    expect(menu.textContent).toContain('⇧⇥ cycles Ask → Bypass');
  });

  it('a stored mode Grok lacks shows as the Ask it runs as (effectiveModeFor)', () => {
    seedGrok({ live: { permissionMode: 'plan' } });
    render(<ModeChip conversationId={CONV} provider="grok" />);
    expect(screen.getByTestId('mode-chip').getAttribute('data-mode')).toBe('default');
  });

  it('⇧Tab in the composer cycles Ask → Bypass with the opt-in, and does nothing without it', async () => {
    const set = vi.spyOn(api.conversations, 'setPermissionMode').mockResolvedValue(undefined);
    seedSettings({ allowBypassPermissions: true, bypassConfirmed: true });
    seedGrok();
    render(<Composer conversationId={CONV} account={GROK} />);
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Grok' }), { key: 'Tab', shiftKey: true });
    });
    expect(set).toHaveBeenCalledWith(CONV, 'bypassPermissions');
    cleanup();
    set.mockClear();
    seedSettings({ allowBypassPermissions: false });
    render(<Composer conversationId={CONV} account={GROK} />);
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Grok' }), { key: 'Tab', shiftKey: true });
    });
    expect(set).not.toHaveBeenCalled();
  });

  it("the menu says when Grok also follows ~/.claude's default mode", async () => {
    seedGrok({ live: { inheritedPermissionMode: { mode: 'acceptEdits', source: 'user' } } });
    render(<ModeChip conversationId={CONV} provider="grok" />);
    await openMenu(screen.getByTestId('mode-chip'));
    expect((await screen.findByTestId('mode-menu-inherited')).textContent).toBe(USER_ACCEPT_EDITS);   // the chip's whole sentence (DESIGN §6.22)
  });
});

describe('the composer on a Grok session', () => {
  it('speaks of Grok, and Attach image is on', () => {
    seedGrok();
    render(<Composer conversationId={CONV} account={GROK} />);
    const box = screen.getByRole('textbox', { name: 'Message Grok' });
    expect(box.getAttribute('placeholder')).toBe('Ask Grok to change something…');
    const image = screen.getByRole('button', { name: 'Attach image' });
    expect(image.getAttribute('aria-disabled')).toBeNull();
    expect(image.getAttribute('aria-description')).toBeNull();
    expect(screen.getByRole('button', { name: 'Attach file' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('a Claude session keeps its copy and its image button', () => {
    useAccountsStore.setState({ accounts: [ACCOUNTS.claude], status: 'ready' });
    render(<Composer conversationId="conv-claude" account={ACCOUNTS.claude} />);
    expect(screen.getByRole('textbox', { name: 'Message Claude' }).getAttribute('placeholder')).toBe('Ask Claude to change something…');
    expect(screen.getByRole('button', { name: 'Attach image' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('a pasted screenshot becomes an image chip', async () => {
    seedGrok();
    // conv-grok is the session under test, not a row in the mock store, so the save is answered here.
    const saved = `/Users/alex/.muxcode/attachments/${CONV}/4ff6ab670a58c142-image.png`;
    const save = vi.spyOn(api.conversations, 'saveAttachment').mockResolvedValue(saved);
    render(<Composer conversationId={CONV} account={GROK} />);
    const shot = new File([new Uint8Array([1, 2, 3])], 'image.png', { type: 'image/png' });
    fireEvent.paste(screen.getByRole('textbox', { name: 'Message Grok' }), { clipboardData: { getData: () => '', files: [shot] } });
    const chip = await screen.findByTestId('composer-chip');
    expect(save).toHaveBeenCalledWith(CONV, expect.objectContaining({ name: 'image.png', type: 'image/png' }));
    expect(chip.getAttribute('data-kind')).toBe('image');
    expect(chip.getAttribute('data-unavailable')).toBeNull();
    expect(chip.getAttribute('title')).toBe(saved);
    expect(notices().some((n) => n.message.startsWith("Couldn't attach"))).toBe(false);
  });

  it('an image chip is sent with the other files', async () => {
    seedGrok();
    useSessionStore.setState({ attachments: { [CONV]: [{ path: '/Users/alex/Desktop/shot.png', kind: 'image' }, { path: 'src/a.ts', kind: 'file' }] } });
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} account={GROK} />);
    const chips = screen.getAllByTestId('composer-chip');
    expect(chips[0]!.getAttribute('data-kind')).toBe('image');
    expect(chips[0]!.getAttribute('data-unavailable')).toBeNull();
    expect(chips[1]!.getAttribute('data-unavailable')).toBeNull();
    const box = screen.getByRole('textbox', { name: 'Message Grok' });
    fireEvent.change(box, { target: { value: 'Use this layout' } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    expect(send).toHaveBeenCalledWith(CONV, 'Use this layout\n\n@/Users/alex/Desktop/shot.png @src/a.ts');
  });

  it('an @-picked image attaches by its extension, as main judges a mention; other files still attach', async () => {
    seedGrok({ conversation: { cwd: TEMPO } });
    vi.spyOn(api.files, 'search').mockImplementation(async (_cwd, query) => (query.startsWith('docs/s')
      ? [{ path: 'docs/screenshot.PNG', name: 'screenshot.PNG', type: 'file' as const }]
      : [{ path: 'docs/notes.md', name: 'notes.md', type: 'file' as const }]));
    const pick = async (text: string, name: RegExp) => {
      cleanup();
      useSessionStore.setState({ attachments: {} });
      render(<Composer conversationId={CONV} cwd={TEMPO} account={GROK} />);
      const box = screen.getByRole('textbox', { name: 'Message Grok' });
      await act(async () => {
        fireEvent.change(box, { target: { value: text, selectionStart: text.length } });
      });
      await screen.findByRole('option', { name });
      await act(async () => {
        fireEvent.keyDown(box, { key: 'Enter' });
      });
    };
    await pick('Use this @docs/s', /screenshot/);
    expect(screen.getAllByTestId('composer-chip').map((c) => c.textContent)).toEqual(['screenshot.PNG']);
    expect(screen.getByTestId('composer-chip').getAttribute('data-unavailable')).toBeNull();
    await pick('Use this @docs/n', /notes/);
    expect(screen.getAllByTestId('composer-chip').map((c) => c.textContent)).toEqual(['notes.md']);
  });

  it('a file chip or a typed @mention whose extension is an image is sent', async () => {
    seedGrok();
    useSessionStore.setState({ attachments: { [CONV]: [{ path: 'docs/screenshot.png', kind: 'file' }] } });
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} account={GROK} />);
    expect(screen.getByTestId('composer-chip').getAttribute('data-unavailable')).toBeNull();
    const box = screen.getByRole('textbox', { name: 'Message Grok' });
    fireEvent.change(box, { target: { value: 'Use this layout' } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    expect(send).toHaveBeenCalledWith(CONV, 'Use this layout\n\n@docs/screenshot.png');
    cleanup();
    useSessionStore.setState({ attachments: { [CONV]: [] } });
    render(<Composer conversationId={CONV} account={GROK} />);
    const again = screen.getByRole('textbox', { name: 'Message Grok' });
    fireEvent.change(again, { target: { value: 'What is in @/Users/alex/Desktop/shot.HEIC ?' } });
    await act(async () => {
      fireEvent.keyDown(again, { key: 'Enter' });
    });
    expect(send).toHaveBeenCalledWith(CONV, 'What is in @/Users/alex/Desktop/shot.HEIC ?');
    expect(useSessionStore.getState().drafts[CONV]).toBe('');
  });

  it('typing /effort ultracode is refused with the draft kept and nothing recorded in the prompt history', async () => {
    seedGrok();
    const record = vi.spyOn(api.prompts, 'record');
    const setEffort = vi.spyOn(api.conversations, 'setEffort');
    render(<Composer conversationId={CONV} account={GROK} />);
    const box = screen.getByRole('textbox', { name: 'Message Grok' });
    fireEvent.change(box, { target: { value: '/effort ultracode' } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    expect(notices().at(-1)).toMatchObject({ level: 'warn', message: featureUnavailableReason('ultracode', 'grok') });
    expect(useSessionStore.getState().drafts[CONV]).toBe('/effort ultracode');
    expect(record).not.toHaveBeenCalled();
    expect(setEffort).not.toHaveBeenCalled();
  });

  it('the "/" menu leaves out what MuxCode refuses, and typing one is refused before it is sent', async () => {
    seedGrok();
    vi.spyOn(api.conversations, 'slashCommands').mockResolvedValue([
      { name: 'compact', description: 'Summarise' }, { name: 'always-approve', argumentHint: 'on|off' }, { name: 'login' }, { name: 'review' },
    ]);
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} account={GROK} />);
    const box = screen.getByRole('textbox', { name: 'Message Grok' });
    await act(async () => {
      fireEvent.change(box, { target: { value: '/', selectionStart: 1 } });
    });
    const menu = await screen.findByTestId('slash-popover');
    await waitFor(() => expect(within(menu).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('/compact'), expect.stringContaining('/review')]));
    await act(async () => {
      fireEvent.change(box, { target: { value: '/always-approve on', selectionStart: 18 } });
    });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    expect(send).not.toHaveBeenCalled();
    expect(notices().at(-1)?.message).toBe("MuxCode doesn't run /always-approve on Grok sessions: it would approve every tool while MuxCode shows Ask.");
    expect(useSessionStore.getState().drafts[CONV]).toBe('/always-approve on');
  });
});

describe('the toolbar of a Grok session', () => {
  it('hides a tab and turns another off with its reason: a click does not open it', () => {
    const onTabChange = vi.fn();
    const reason = featureUnavailableReason('backgroundAgents', 'grok')!;
    render(<SessionToolbar tab="chat" onTabChange={onTabChange} agentCount={2} hidden={['browser']} unavailable={{ agents: reason }} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Chat', 'Files', 'Git', 'Tasks', 'Agents', 'Terminal']);
    const agents = screen.getByRole('tab', { name: 'Agents' });
    expect(agents.getAttribute('aria-disabled')).toBe('true');
    expect(agents.getAttribute('aria-description')).toBe(reason);
    fireEvent.click(agents);
    expect(onTabChange).not.toHaveBeenCalled();
    // The arrow keys skip it (and the hidden one): left of Chat wraps to Terminal.
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowLeft' });
    expect(onTabChange).toHaveBeenLastCalledWith('terminal');
    cleanup();
    render(<SessionToolbar tab="tasks" onTabChange={onTabChange} hidden={['browser']} unavailable={{ agents: reason }} />);
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    expect(onTabChange).toHaveBeenLastCalledWith('terminal');
    // The tab a route opened anyway reads as selected, not as off.
    cleanup();
    render(<SessionToolbar tab="agents" onTabChange={onTabChange} hidden={['browser']} unavailable={{ agents: reason }} />);
    expect(screen.getByRole('tab', { name: 'Agents' }).getAttribute('aria-disabled')).toBeNull();
  });
});

describe('SessionView on a Grok session (the grok mock scenario)', () => {
  const grokMux = createMockMux({ scenario: 'grok' });
  beforeEach(async () => {
    // The session keeps a Claude segment's choices for later (Chrome and computer control on): none of them may show on Grok.
    vi.spyOn(api.conversations, 'open').mockImplementation(async (id, o) => {
      const opened = await grokMux.conversations.open(id, o);
      return { ...opened, conversation: { ...opened.conversation, chrome: true, computer: true } };
    });
    useAccountsStore.setState({ accounts: await grokMux.accounts.list(), status: 'ready' });
    useProjectsStore.setState({ projects: await grokMux.projects.list(), summaries: await grokMux.projects.summaries() });
  });

  it('no Computer or browser indicators, no Browser tab, Agents off; the header has no "Saved locally" and shows the inherited mode', async () => {
    render(<SessionView conversationId={MOCK_GROK_CONVERSATION_ID} tab="chat" />);
    await waitFor(() => expect(useSessionStore.getState().sessions[MOCK_GROK_CONVERSATION_ID]?.status).toBe('ready'));
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('id'))).not.toContain('session-tab-browser');
    expect(screen.getByRole('tab', { name: 'Agents' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByTestId('computer-chip-group')).toBeNull();
    expect(screen.queryByTestId('browser-indicator')).toBeNull();
    expect(screen.queryByTestId('browser-indicator-tabs')).toBeNull();
    const header = screen.getByTestId('session-header');
    expect(header.textContent).not.toContain('Saved locally');
    expect(within(header).getByTestId('inherited-mode-chip').getAttribute('aria-label')).toBe(USER_ACCEPT_EDITS);
    expect(within(header).getByRole('button', { name: 'Model: Grok 4.7 · High' })).toBeTruthy();
    // Grok's permission card is up, about Grok.
    expect(screen.getByText('Allow Grok to use Write?')).toBeTruthy();
  });

  it('the Agents tab, reached by its route, says why there is nothing to show', async () => {
    render(<SessionView conversationId={MOCK_GROK_CONVERSATION_ID} tab="agents" />);
    await waitFor(() => expect(useSessionStore.getState().sessions[MOCK_GROK_CONVERSATION_ID]?.status).toBe('ready'));
    expect(screen.getByTestId('agents-unavailable').textContent).toContain("MuxCode can't show Grok's background work yet");
  });
});

describe('the session header of a Grok session', () => {
  it('drops "Saved locally" and the agents pill; the inherited chip goes icon-only when narrow', () => {
    seedGrok();
    const entry = useSessionStore.getState().sessions[CONV]!;
    render(<SessionHeader conversationId={CONV} conversation={entry.conversation} items={[]} live={entry.live} account={GROK} provider="grok" />);
    expect(screen.getByTestId('session-header-meta').textContent).not.toContain('Saved locally');
    expect(screen.queryByTestId('inherited-mode-chip')).toBeNull();   // nothing inherited
    cleanup();
    render(<InheritedModeChip inherited={{ mode: 'acceptEdits', source: 'project' }} />);
    const chip = screen.getByTestId('inherited-mode-chip');
    expect(chip.textContent).toBe('Also follows .claude: Accept edits');
    // The tooltip and the accessible name say it whole (DESIGN §6.22).
    const whole = "Grok also follows this project's .claude default mode: Accept edits. MuxCode can't turn it off over ACP: change "
      + 'permissions.defaultMode ("acceptEdits") in the project\'s .claude/settings.json or settings.local.json.';
    expect(chip.getAttribute('aria-label')).toBe(whole);
    expect(chip.getAttribute('title')).toBe(whole);
    cleanup();
    render(<InheritedModeChip inherited={{ mode: 'auto', source: 'user' }} iconOnly />);
    expect(screen.getByTestId('inherited-mode-chip').textContent).toBe('');
  });
});

describe('the model and effort picker on a Grok session', () => {
  async function openPicker() {
    seedGrok();
    const entry = useSessionStore.getState().sessions[CONV]!;
    const list = vi.spyOn(api.conversations, 'listModels').mockResolvedValue(MOCK_GROK_MODELS);
    render(<ModelEffortPicker conversationId={CONV} conversation={entry.conversation} live={entry.live} account={GROK} provider="grok" />);
    expect(screen.getByTestId('session-model').textContent).toBe('Grok 4.7 · High');
    await openMenu(screen.getByTestId('session-model'));
    await waitFor(() => expect(list).toHaveBeenCalledWith(CONV));
    return screen.findByTestId('model-effort-popover');
  }

  it("lists the session's Grok models, has no Ultracode stop and no specific-model row", async () => {
    const pop = await openPicker();
    expect(within(pop).getAllByRole('radio').map((r) => r.textContent)).toEqual([expect.stringContaining('Grok 4.7'), expect.stringContaining('Grok 4.5')]);
    expect(within(pop).getByRole('radio', { checked: true }).textContent).toContain('Grok 4.7');
    expect(within(pop).queryByTestId('specific-model-open')).toBeNull();
    const control = within(pop).getByTestId('effort-control');
    expect(control.querySelector('[data-effort="ultracode"]')).toBeNull();
    expect([...control.querySelectorAll('[data-effort]')].map((s) => [s.getAttribute('data-effort'), s.getAttribute('data-enabled')])).toEqual([
      ['default', 'true'], ['low', 'true'], ['medium', 'true'], ['high', 'true'], ['xhigh', 'true'], ['max', 'false'],
    ]);
    expect(control.textContent).toContain('Max');
    expect(control.textContent).not.toContain('Ultracode');
  });

  it("a pick goes to agentSettings.grok, never the Claude model", async () => {
    const set = vi.spyOn(api.conversations, 'setModel').mockResolvedValue(undefined);
    const pop = await openPicker();
    await act(async () => {
      fireEvent.click(within(pop).getByRole('radio', { name: /Grok 4\.5/ }));
    });
    expect(set).toHaveBeenCalledWith(CONV, 'grok-4.5');
    const c = useSessionStore.getState().sessions[CONV]!.conversation!;
    expect(c.agentSettings?.grok).toEqual({ model: 'grok-4.5', effort: 'high' });
    expect(c.model).toBe('opus');
  });

  it('an effort pick is one setEffort; Ultracode (typed as /effort ultracode) is refused here, never sent', async () => {
    seedGrok();
    const effort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const ultra = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    await useSessionStore.getState().setEffortChoice(CONV, 'low');
    expect(effort).toHaveBeenCalledWith(CONV, 'low');
    expect(useSessionStore.getState().sessions[CONV]!.conversation!.agentSettings?.grok?.effort).toBe('low');
    expect(useSessionStore.getState().sessions[CONV]!.conversation!.effort).toBeUndefined();
    await useSessionStore.getState().setEffortChoice(CONV, 'ultracode');
    expect(ultra).not.toHaveBeenCalled();
    expect(effort).toHaveBeenCalledTimes(1);
    expect(notices().at(-1)?.message).toBe(featureUnavailableReason('ultracode', 'grok'));
  });
});

describe('the permission card for a Grok request', () => {
  const props = { waiting: 1, busy: false, cwd: TEMPO, planText: '', variant: 'session' as const, keys: { allow: '↵', deny: 'esc' }, onKeepPlanning: () => {} };

  it("asks about Grok, offers Allow for this session with Grok's words as its hint, and says the deny ends the turn", () => {
    const onDecide = vi.fn();
    render(<PermissionCard {...props} request={write} provider="grok" denyNote="" onDecide={onDecide} />);
    expect(screen.getByText('Allow Grok to use Write?')).toBeTruthy();
    const always = screen.getByTestId('permission-always');
    expect(always.textContent).toContain('Allow for this session');
    expect(always.getAttribute('title')).toBe('Yes, allow all edits during this session');
    expect(screen.getByTestId('permission-deny-ends-turn').textContent).toBe(
      "Deny ends Grok's turn. Type a note below first to tell Grok what to do instead; it is sent as your next message.",
    );
    fireEvent.click(always);
    expect(onDecide).toHaveBeenLastCalledWith({ behavior: 'allow', updatedPermissions: write.suggestions });
  });

  it('with a note typed the line says it is sent next, and Deny carries it', () => {
    const onDecide = vi.fn();
    render(<PermissionCard {...props} request={write} provider="grok" denyNote="Keep the old strings" onDecide={onDecide} />);
    expect(screen.getByTestId('permission-deny-ends-turn').textContent).toBe('Ends this turn — your note is sent next');
    fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    expect(onDecide).toHaveBeenLastCalledWith({ behavior: 'deny', message: 'Keep the old strings' });
  });

  it("names a subagent's request, and never offers an option that would write permission.toml (D27)", () => {
    const request: PermissionRequest = { ...write, fromSubagent: true, suggestions: [{ type: 'acpOption', optionId: 'always-allow', name: "Yes, and don't ask again", destination: 'session' }] };
    render(<PermissionCard {...props} request={request} provider="grok" onDecide={() => {}} />);
    expect(screen.getByText("Allow Grok's subagent to use Write?")).toBeTruthy();
    expect(screen.queryByTestId('permission-always')).toBeNull();
    // The inbox card has its own reply box: the line only says what a deny does.
    expect(screen.getByTestId('permission-deny-ends-turn').textContent).toBe("Deny ends Grok's turn.");
  });

  it("a Claude request keeps the CLI's own title and no deny line", () => {
    const claude: PermissionRequest = { requestId: 'p', toolName: 'Bash', toolUseId: 't', title: 'Run the tests?', input: { command: 'npm test' } };
    expect(requestTitle(claude)).toBe('Run the tests?');
    expect(requestTitle({ ...claude, title: undefined })).toBe('Allow Claude to use Bash?');
    expect(requestTitle(claude, 'grok')).toBe('Allow Grok to use Bash?');
    render(<PermissionCard {...props} request={claude} onDecide={() => {}} />);
    expect(screen.queryByTestId('permission-deny-ends-turn')).toBeNull();
  });

  it('in the session, esc denies with the composer text as the note, and the draft is cleared once main has it', async () => {
    seedGrok({ live: { phase: 'requires_action', pendingPermissions: [write] } });
    useSessionStore.setState({ drafts: { [CONV]: 'Keep the old strings' } });
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    const chat = { conversationId: CONV, cwd: TEMPO, userInitial: 'A', focusBanner: () => false, providerAt: () => 'grok' as const };
    render(<SessionChatProvider value={chat}><PermissionPrompt conversationId={CONV} requests={[write]} /></SessionChatProvider>);
    expect(screen.getByTestId('permission-deny-ends-turn').textContent).toBe('Ends this turn — your note is sent next');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(respond).toHaveBeenCalledWith(CONV, 'acp-1-0', { behavior: 'deny', message: 'Keep the old strings' });
    expect(useSessionStore.getState().drafts[CONV]).toBe('');
  });

  it('a note that is a command MuxCode refuses is refused as a send is: nothing answered, the card and the draft stay (D12)', async () => {
    seedGrok({ live: { phase: 'requires_action', pendingPermissions: [write] } });
    useSessionStore.setState({ drafts: { [CONV]: '/always-approve on' } });
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    const chat = { conversationId: CONV, cwd: TEMPO, userInitial: 'A', focusBanner: () => false, providerAt: () => 'grok' as const };
    render(<SessionChatProvider value={chat}><PermissionPrompt conversationId={CONV} requests={[write]} /></SessionChatProvider>);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });
    expect(respond).not.toHaveBeenCalled();
    expect(notices().at(-1)).toMatchObject({
      level: 'warn', message: "MuxCode doesn't run /always-approve on Grok sessions: it would approve every tool while MuxCode shows Ask.",
    });
    expect(useSessionStore.getState().drafts[CONV]).toBe('/always-approve on');
    expect(screen.getByText('Allow Grok to use Write?')).toBeTruthy();
    // A plain deny is never a note, so it is never refused.
    act(() => useSessionStore.setState({ drafts: { [CONV]: '' } }));
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(respond).toHaveBeenCalledWith(CONV, 'acp-1-0', { behavior: 'deny', message: 'The user denied this tool use.' });
  });
});

describe('no agent browser on a Grok session (DESIGN §6.22)', () => {
  it('the right panel has no browser dock, open or collapsed; a Claude session keeps it', async () => {
    seedGrok();
    useUiStore.setState({ terminalOpen: false, browserDockOpen: true });
    const { unmount } = render(<TooltipProvider><RightPanel conversationId={CONV} /></TooltipProvider>);
    expect(screen.queryByTestId('browser-dock')).toBeNull();
    expect(screen.queryByTestId('browser-dock-collapsed')).toBeNull();
    unmount();
    useSessionStore.setState({
      sessions: { [CONV]: { status: 'ready', items: [], index: {}, conversation: conversation({ segments: [], initialAccountId: ACCOUNTS.claude.id }), live: grokLive({ provider: undefined, accountId: ACCOUNTS.claude.id }) } },
    });
    useUiStore.setState({ browserDockOpen: false });
    render(<TooltipProvider><RightPanel conversationId={CONV} /></TooltipProvider>);
    expect(screen.getByTestId('browser-dock-collapsed')).toBeTruthy();
  });

  it('⌘⇧J does nothing on a Grok session, and the palette has no "Show the browser"', () => {
    seedGrok();
    useUiStore.setState({ route: { name: 'session', conversationId: CONV, tab: 'chat' }, browserDockOpen: false });
    runDefaultShortcut('browserDock');
    expect(useUiStore.getState().browserDockOpen).toBe(false);
    const summary = { conversation: conversation(), live: grokLive(), status: 'idle' } as unknown as SessionSummary;
    const ids = (s: SessionSummary) => buildCommands({
      route: { name: 'session', conversationId: CONV, tab: 'chat' }, summary: s, projects: [], accounts: [ACCOUNTS.claude, GROK], usage: {}, theme: 'dark',
    }).map((c) => c.id);
    expect(ids(summary)).not.toContain('show-browser');
    expect(ids({ ...summary, live: grokLive({ provider: undefined, accountId: ACCOUNTS.claude.id }), conversation: conversation({ segments: [], initialAccountId: ACCOUNTS.claude.id }) })).toContain('show-browser');
  });
});
