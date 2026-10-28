// @vitest-environment jsdom
// New session popover (DESIGN §6.4): worktree branch `session/<slug>` validation, default account, MCP line, create → route.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountUsageState, Conversation } from '@shared/models';
import { GROK_SESSIONS_UNAVAILABLE } from '@shared/providers';
import { NewSessionPopover } from '../../../../src/renderer/src/components/home/NewSessionPopover';
import {
  accountSelectable, branchNameError, defaultAccountFor, defaultBranchFor, mcpSummary, slugifySessionName,
} from '../../../../src/renderer/src/components/home/newSessionModel';
import { looksLikeGitUrl, repoNameFromUrl } from '../../../../src/renderer/src/components/home/projectActions';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { seedStores, stubDom, tick } from './fixtures';

describe('branch slug + validation', () => {
  it('slugifies the session name into session/<slug>', () => {
    expect(slugifySessionName('Availability calendar sync')).toBe('availability-calendar-sync');
    expect(slugifySessionName('  Fix: "Café" header (v2)!! ')).toBe('fix-cafe-header-v2');
    expect(slugifySessionName('???')).toBe('');
    expect(slugifySessionName('x'.repeat(80))).toHaveLength(48);
    expect(defaultBranchFor('Availability calendar sync')).toBe('session/availability-calendar-sync');
    expect(defaultBranchFor('')).toBe('session/new-session');
  });

  it('accepts valid branch names', () => {
    for (const ok of ['session/availability-sync', 'feat/routines', 'fix_123', 'release/2.1.x', 'a']) expect(branchNameError(ok)).toBeUndefined();
  });

  it.each([
    ['', 'Enter a branch name'],
    ['session/has space', 'spaces'],
    ['session/a..b', '..'],
    ['session/ends.lock', '.lock'],
    ['session/.hidden', '.lock'],
    ['-leading', '“-”'],
    ['/leading', '“/”'],
    ['trailing/', '“/”'],
    ['trailing.', '“.”'],
    ['double//slash', '//'],
    ['what?', '~ ^ : ? * ['],
    ['col:on', '~ ^ : ? * ['],
    ['back\\slash', '~ ^ : ? * ['],
    ['at@{1}', '@{'],
    ['@', '@{'],
  ])('rejects %j', (branch, fragment) => {
    expect(branchNameError(branch)).toContain(fragment);
  });

  it('rejects a branch that already exists', () => {
    expect(branchNameError('main', ['main', 'feature/carer-home'])).toBe('A branch named main already exists');
  });
});

describe('accounts for a new session', () => {
  const account = (id: string, extra: Partial<Account> = {}) => ({ id, alias: id, status: 'ready', ...extra }) as Account;
  const usage: Record<string, AccountUsageState> = {};

  it('project default → app default → first selectable; skips disconnected and disallowed accounts', () => {
    const accounts = [account('claude'), account('claude-work'), account('claude-ops', { status: 'needs_signin' })];
    const project = { id: 'p', name: 'Harbor', path: '/Users/alex/Projects/harbor', addedAt: 0 };
    expect(defaultAccountFor(accounts, usage, { ...project, defaultAccountId: 'claude-work' }, { defaultAccountId: 'claude' })).toBe('claude-work');
    expect(defaultAccountFor(accounts, usage, project, { defaultAccountId: 'claude' })).toBe('claude');
    expect(defaultAccountFor(accounts, usage, { ...project, defaultAccountId: 'claude-ops' }, undefined)).toBe('claude');
    expect(defaultAccountFor(accounts, usage, { ...project, allowedAccountIds: ['claude-work'] }, { defaultAccountId: 'claude' })).toBe('claude-work');
    expect(accountSelectable(accounts[2]!, undefined, project)).toEqual({ ok: false, reason: 'Disconnected' });
    // A turn found its sign-in dead (§5.6): the popover's row says which.
    const revoked = account('claude-ops', { status: 'needs_signin', signInLost: { reason: 'revoked', at: 0 } });
    expect(accountSelectable(revoked, undefined, project)).toEqual({ ok: false, reason: 'Disconnected · Sign-in was revoked' });
    expect(accountSelectable(accounts[0]!, undefined, { id: 'p', allowedAccountIds: ['claude-work'] })).toEqual({ ok: false, reason: 'Not allowed in this project' });
  });

  it('skips a limited project or app default for an available account; all limited → the project default still wins', () => {
    const now = 1_800_000_000_000;
    const limited = (accountId: string): AccountUsageState => ({
      accountId, probing: false, block: { accountId, kind: 'five_hour', scope: 'account', resetsAt: now + 3_600_000, observedAt: now },
    });
    const accounts = [account('claude'), account('claude-work'), account('claude-client')];
    const project = { id: 'p', name: 'Harbor', path: '/Users/alex/Projects/harbor', addedAt: 0, defaultAccountId: 'claude-work' };
    const workLimited = { 'claude-work': limited('claude-work') };
    expect(defaultAccountFor(accounts, workLimited, project, { defaultAccountId: 'claude' }, now)).toBe('claude');
    expect(defaultAccountFor(accounts, { ...workLimited, claude: limited('claude') }, project, { defaultAccountId: 'claude' }, now)).toBe('claude-client');
    const all = { claude: limited('claude'), 'claude-work': limited('claude-work'), 'claude-client': limited('claude-client') };
    expect(defaultAccountFor(accounts, all, project, { defaultAccountId: 'claude' }, now)).toBe('claude-work');
    expect(defaultAccountFor(accounts, all, { ...project, defaultAccountId: undefined }, { defaultAccountId: 'claude' }, now)).toBe('claude');
    // A limited account stays selectable (it can still be picked by hand).
    expect(accountSelectable(accounts[1]!, workLimited['claude-work'], project)).toEqual({ ok: true });
  });

  it('a Grok account starts a session only while the Mac runs Grok sessions (AppInfo.grokBinary, ARCHITECTURE §2e)', () => {
    const accounts = [account('grok-team', { provider: 'grok' }), account('claude')];
    const project = { id: 'p', name: 'Harbor', path: '/Users/alex/Projects/harbor', addedAt: 0 };
    expect(accountSelectable(accounts[0]!, undefined, project, true)).toEqual({ ok: true });
    expect(accountSelectable(accounts[0]!, undefined, { id: 'p', allowedAccountIds: ['claude'] }, true)).toEqual({ ok: false, reason: 'Not allowed in this project' });
    // Grok sessions on: it is a choice like any other (the first selectable when listed first; main lists Claude accounts first).
    expect(defaultAccountFor(accounts, usage, project, undefined, undefined, true)).toBe('grok-team');
    expect(defaultAccountFor(accounts, usage, project, { defaultAccountId: 'claude' }, undefined, true)).toBe('claude');
  });

  it('without Grok sessions a Grok account starts none: never the default, never selectable, with why', () => {
    const accounts = [account('grok-team', { provider: 'grok' }), account('claude'), account('claude-work')];
    const project = { id: 'p', name: 'Harbor', path: '/Users/alex/Projects/harbor', addedAt: 0 };
    expect(accountSelectable(accounts[0]!, undefined, project)).toEqual({ ok: false, reason: GROK_SESSIONS_UNAVAILABLE });
    expect(accountSelectable(accounts[0]!, undefined, { id: 'p', allowedAccountIds: ['claude'] })).toEqual({ ok: false, reason: GROK_SESSIONS_UNAVAILABLE });
    expect(defaultAccountFor(accounts, usage, { ...project, defaultAccountId: 'grok-team' }, { defaultAccountId: 'grok-team' })).toBe('claude');
    expect(defaultAccountFor(accounts, usage, project, undefined)).toBe('claude');   // first selectable: past the Grok one
    expect(defaultAccountFor([accounts[0]!], usage, project, { defaultAccountId: 'grok-team' })).toBeUndefined();
  });

  it('summarises MCP servers like the design', () => {
    expect(mcpSummary([{ name: 'linear' }, { name: 'github' }])).toBe('2 MCP servers · linear, github');
    expect(mcpSummary([{ name: 'figma' }])).toBe('1 MCP server · figma');
    expect(mcpSummary([])).toBe('No MCP servers');
    expect(mcpSummary([{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }])).toBe('4 MCP servers · a, b, c, …');
  });
});

describe('Git URL paste', () => {
  it('recognises clone URLs and derives the folder name', () => {
    for (const ok of ['https://github.com/acme/harbor.git', 'https://github.com/acme/harbor', 'git@git.example.com:acme/harbor.git', 'ssh://git@git.example.com:2222/acme/harbor.git']) {
      expect(looksLikeGitUrl(ok)).toBe(true);
    }
    for (const no of ['https://example.com/docs', 'harbor', 'git clone https://github.com/acme/harbor.git', '']) expect(looksLikeGitUrl(no)).toBe(false);
    expect(repoNameFromUrl('git@git.example.com:acme/harbor.git')).toBe('harbor');
    expect(repoNameFromUrl('https://github.com/acme/nimbus-api/')).toBe('nimbus-api');
  });
});

describe('NewSessionPopover', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/home';
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  async function open(projectId = 'proj-harbor') {
    const onOpenChange = vi.fn();
    render(<NewSessionPopover projectId={projectId} open onOpenChange={onOpenChange} />);
    await act(tick);
    await act(tick);
    return { onOpenChange, dialog: await screen.findByTestId('new-session-popover') };
  }

  const createButton = () => screen.getByRole('button', { name: /Create session/ }) as HTMLButtonElement;
  const branchInput = () => screen.getByRole('textbox', { name: 'Worktree branch' }) as HTMLInputElement;

  /** The Effort dragger (DESIGN §6.4/§6.1): six stops, dragged rather than clicked, so a test has to measure the track itself. */
  const STOPS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
  const stop = (choice: string) => screen.getByTestId('effort-track').querySelector<HTMLElement>(`[data-effort="${choice}"]`)!;
  const TRACK = { left: 100, width: 318 };   // the 346 px popover, less its 14 px body padding on each side
  function dragTo(choice: (typeof STOPS)[number]) {
    const track = screen.getByTestId('effort-track');
    track.getBoundingClientRect = () =>
      ({ ...TRACK, top: 0, bottom: 20, height: 20, right: TRACK.left + TRACK.width, x: TRACK.left, y: 0, toJSON: () => ({}) }) as DOMRect;
    const x = TRACK.left + 7 + STOPS.indexOf(choice) * ((TRACK.width - 14) / 5);
    fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientX: x });
    fireEvent.pointerUp(track, { pointerId: 1 });
  }

  it('shows the project, skips the limited project default for the app default and lists its MCP servers', async () => {
    await open();
    expect(screen.getByText('in Harbor · ~/Projects/harbor')).toBeTruthy();
    // Harbor's default (claude-work) is limited: the popover starts on the app default (claude) with its MCP line.
    const trigger = screen.getByRole('combobox', { name: 'Account for this session' });
    expect(trigger.textContent).toContain('claude');
    expect(trigger.textContent).not.toContain('claude-work');
    expect(trigger.textContent).toContain('MCP server');
    expect(screen.queryByTestId('new-session-limited')).toBeNull();
    expect(createButton().disabled).toBe(false);
  });

  it('picking a limited account by hand warns under the select and keeps Create enabled', async () => {
    await open();
    const accountSelect = Array.from(document.querySelectorAll('select')).find((el) => Array.from(el.options).some((o) => o.value === 'acc-claude-work'))!;
    fireEvent.change(accountSelect, { target: { value: 'acc-claude-work' } });
    await act(tick);
    const warning = screen.getByTestId('new-session-limited');
    expect(warning.getAttribute('role')).toBe('status');
    expect(warning.textContent).toMatch(/^claude-work is limited · resets .+\. It can't take new requests until the limit resets\.$/);
    expect(createButton().disabled).toBe(false);
  });

  it('proposes session/<slug> from the name and validates the branch', async () => {
    await open();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('Session name'), { target: { value: 'Availability calendar sync' } });
    expect(branchInput().value).toBe('session/availability-calendar-sync');

    fireEvent.change(branchInput(), { target: { value: 'session/bad branch' } });
    expect(screen.getByRole('alert').textContent).toContain('spaces');
    expect(createButton().disabled).toBe(true);

    fireEvent.change(branchInput(), { target: { value: 'main' } });   // exists in the mock repo
    expect(screen.getByRole('alert').textContent).toBe('A branch named main already exists');
    expect(createButton().disabled).toBe(true);

    // Once edited, the branch no longer follows the name.
    fireEvent.change(branchInput(), { target: { value: 'session/calendar' } });
    fireEvent.change(screen.getByLabelText('Session name'), { target: { value: 'Renamed' } });
    expect(branchInput().value).toBe('session/calendar');
    expect(createButton().disabled).toBe(false);
  });

  it('creates the session with the worktree and routes to it', async () => {
    const created = { id: 'conv-new', projectId: 'proj-harbor', title: 'Availability calendar sync' } as Conversation;
    const create = vi.spyOn(api.conversations, 'create').mockResolvedValue(created);
    const { onOpenChange } = await open();
    fireEvent.change(screen.getByLabelText('Session name'), { target: { value: 'Availability calendar sync' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.keyDown(screen.getByLabelText('Session name'), { key: 'Enter', metaKey: true });
    await act(tick);
    expect(create).toHaveBeenCalledWith('proj-harbor', {
      accountId: 'acc-claude',
      title: 'Availability calendar sync',
      permissionMode: 'default',
      worktree: { branch: 'session/availability-calendar-sync', baseBranch: 'feature/carer-home' },
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(window.location.hash).toBe('#/s/conv-new');
    // The new session's composer takes the focus (not the sidebar row that opened the popover).
    expect(useUiStore.getState().composerFocusRequest).toMatchObject({ conversationId: 'conv-new' });
  });

  it('offers an Ultracode switch beside the Effort dragger and starts the session with both pieces of state', async () => {
    // Ultracode is its own switch (DESIGN §6.1) and runs at whatever level is picked: the new session carries the level AND the flag,
    // since ultracode is a session flag rather than a create option (§4 CreateConversationOptions) — stored on the fresh conversation.
    const created = { id: 'conv-new', projectId: 'proj-harbor', title: 'Ultra run' } as Conversation;
    const create = vi.spyOn(api.conversations, 'create').mockResolvedValue(created);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    await open();
    const sw = () => screen.getByRole('switch', { name: 'Ultracode' });
    expect(stop('max')).toBeTruthy();
    expect(screen.getByTestId('effort-track').querySelector('[data-effort="ultracode"]')).toBeNull();
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect((sw() as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('effort-value').textContent).toBe('Default');

    dragTo('medium');
    await act(tick);
    fireEvent.click(sw());
    await act(tick);
    expect(sw().getAttribute('aria-checked')).toBe('true');
    // The level stays what was picked; the switch and its label carry the sheen, and the note says what it does.
    expect(screen.getByTestId('effort-value').textContent).toBe('Medium');
    expect(screen.getByTestId('effort-fill').className).not.toContain('sheen');
    expect(screen.getByTestId('ultracode-label').className).toContain('sheen-text');
    expect(within(screen.getByTestId('new-session-effort')).getByText('Ultracode: Workflow orchestration at any effort level.')).toBeTruthy();

    fireEvent.click(createButton());
    await act(tick);
    expect(create).toHaveBeenCalledWith('proj-harbor', expect.objectContaining({ accountId: 'acc-claude', effort: 'medium' }));
    expect(setUltracode).toHaveBeenCalledWith('conv-new', true);
    expect(window.location.hash).toBe('#/s/conv-new');
  });

  it('changing the level keeps the switch on; with the switch off the new session gets no ultracode', async () => {
    const created = { id: 'conv-new', projectId: 'proj-harbor', title: 'Low run' } as Conversation;
    const create = vi.spyOn(api.conversations, 'create').mockResolvedValue(created);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    await open();
    fireEvent.click(screen.getByRole('switch', { name: 'Ultracode' }));
    await act(tick);
    dragTo('low');
    await act(tick);
    expect(screen.getByTestId('effort-value').textContent).toBe('Low');
    expect(screen.getByRole('switch', { name: 'Ultracode' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('switch', { name: 'Ultracode' }));
    await act(tick);
    fireEvent.click(createButton());
    await act(tick);
    expect(create).toHaveBeenCalledWith('proj-harbor', expect.objectContaining({ effort: 'low' }));
    expect(setUltracode).not.toHaveBeenCalled();
  });

  it('moves with the keyboard too, one stop at a time, and never past the ends', async () => {
    await open();
    const thumb = screen.getByTestId('effort-thumb');
    expect(thumb.tabIndex).toBe(0);   // the single tab stop of the control
    fireEvent.keyDown(thumb, { key: 'ArrowRight' });
    await act(tick);
    expect(screen.getByTestId('effort-value').textContent).toBe('Low');
    fireEvent.keyDown(thumb, { key: 'Home' });
    await act(tick);
    expect(screen.getByTestId('effort-value').textContent).toBe('Default');
    fireEvent.keyDown(thumb, { key: 'ArrowLeft' });
    await act(tick);
    expect(screen.getByTestId('effort-value').textContent).toBe('Default');
    fireEvent.keyDown(thumb, { key: 'End' });
    await act(tick);
    expect(screen.getByTestId('effort-value').textContent).toBe('Max');
  });

  it('focus after closing: a create leaves the anchor alone, Cancel returns to it', async () => {
    const anchor = document.createElement('button');
    anchor.setAttribute('data-new-session-anchor', 'top');
    anchor.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 28, width: 200, height: 28, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(anchor);
    try {
      vi.spyOn(api.conversations, 'create').mockResolvedValue({ id: 'conv-focus', projectId: 'proj-harbor', title: 'x' } as Conversation);
      // Controlled like App: onOpenChange(false) closes it.
      function Harness() {
        const [isOpen, setOpen] = useState(true);
        return <NewSessionPopover projectId="proj-harbor" open={isOpen} onOpenChange={setOpen} />;
      }
      const view = render(<Harness />);
      await act(tick);
      await act(tick);
      await act(async () => {
        fireEvent.keyDown(screen.getByLabelText('Session name'), { key: 'Enter', metaKey: true });
        await tick();
      });
      await act(tick);
      expect(screen.queryByTestId('new-session-popover')).toBeNull();
      expect(document.activeElement).not.toBe(anchor);
      view.unmount();

      render(<Harness />);
      await act(tick);
      await act(tick);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await tick();
      });
      await act(tick);
      expect(screen.queryByTestId('new-session-popover')).toBeNull();
      expect(document.activeElement).toBe(anchor);
    } finally {
      anchor.remove();
    }
  });

  it('omits the title and worktree when left empty; shows API errors inline', async () => {
    const create = vi.spyOn(api.conversations, 'create').mockRejectedValue(new Error('worktree path already exists'));
    const { onOpenChange } = await open('proj-tempo');
    fireEvent.click(createButton());
    await act(tick);
    expect(create).toHaveBeenCalledWith('proj-tempo', { accountId: 'acc-claude', title: undefined, permissionMode: 'default', worktree: undefined });
    expect(screen.getByRole('alert').textContent).toBe('worktree path already exists');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('lists the chosen account\'s CLI models (default first) and creates the session with the picked model', async () => {
    const create = vi.spyOn(api.conversations, 'create').mockResolvedValue({ id: 'conv-new', projectId: 'proj-tempo', title: 'New session' } as Conversation);
    await open('proj-tempo');                                             // Tempo's default account: claude (the full lineup)
    const trigger = screen.getByRole('combobox', { name: 'Model' });
    expect(trigger.textContent).toContain('Default');
    // Radix renders a hidden native <select> inside the form for each Select; the model one lists the account's model values.
    const selects = Array.from(document.querySelectorAll('select'));
    const modelSelect = selects.find((el) => Array.from(el.options).some((o) => o.value === 'claude-fable-5-1[1m]'))!;
    expect(Array.from(modelSelect.options).map((o) => o.value).filter(Boolean)).toEqual(['default', 'opus', 'claude-fable-5-1[1m]', 'sonnet', 'haiku']);
    fireEvent.change(modelSelect, { target: { value: 'claude-fable-5-1[1m]' } });
    await act(tick);
    expect(screen.getByRole('combobox', { name: 'Model' }).textContent).toContain('Fable');
    fireEvent.click(createButton());
    await act(tick);
    expect(create).toHaveBeenCalledWith('proj-tempo', { accountId: 'acc-claude', model: 'claude-fable-5-1[1m]', title: undefined, permissionMode: 'default', worktree: undefined });
  });

  it('switching to an account without the picked model falls back to its default', async () => {
    await open('proj-tempo');
    const selects = () => Array.from(document.querySelectorAll('select'));
    const modelSelect = () => selects().find((el) => Array.from(el.options).some((o) => o.value === 'haiku'))!;
    fireEvent.change(modelSelect(), { target: { value: 'claude-fable-5-1[1m]' } });
    await act(tick);
    const accountSelect = selects().find((el) => Array.from(el.options).some((o) => o.value === 'acc-claude-work'))!;
    fireEvent.change(accountSelect, { target: { value: 'acc-claude-work' } });   // Team: no Fable
    await act(tick);
    expect(screen.getByRole('combobox', { name: 'Model' }).textContent).toContain('Default');
    expect(Array.from(modelSelect().options).map((o) => o.value)).not.toContain('claude-fable-5-1[1m]');
  });

  it('cannot create on a disconnected default account', async () => {
    const accounts = useAccountsStore.getState().accounts.map((a) => ({ ...a, status: 'needs_signin' as const }));
    useAccountsStore.setState({ accounts });
    useUsageStore.setState({ states: {} });
    await open();
    expect(createButton().disabled).toBe(true);
    expect(useProjectsStore.getState().projects.length).toBeGreaterThan(0);
  });
});
