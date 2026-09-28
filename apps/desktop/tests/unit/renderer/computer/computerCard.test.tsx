// @vitest-environment jsdom
// The computer control card (plan §6.2, Direction B b-approval) as the session shows it: its head, Claude's words, the See / Click / Type
// matrix in this version (see and click; Full control not yet), what stands in the way of a click (the helper's Accessibility, with the
// button that asks for it — for the helper, never MuxCode), the warnings, the "blocked whatever you choose" line, and its answers — ↵ and
// Allow send exactly one of the request's own grant suggestions (main rejects a plain allow), esc and Deny deny. Placeholder apps and
// names only.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppRef, ComputerAccessRequest, ComputerGrantSuggestion } from '@shared/computer';
import type { LiveSessionState, PermissionRequest, SessionSummary } from '@shared/models';
import { PermissionCard } from '../../../../src/renderer/src/components/session/PermissionCard';
import { PermissionPrompt } from '../../../../src/renderer/src/components/session/PermissionPrompt';
import { api } from '../../../../src/renderer/src/lib/api';
import { useComputerStore } from '../../../../src/renderer/src/state/computerStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { installDomShims, resetSessionStore, seedAccounts } from '../session/fixtures';

const CONV = 'conv-computer-card';
const app = (bundleId: string, name: string, teamId: string | null = null): AppRef => ({ bundleId, name, teamId, platform: teamId === null, signed: true });
const PREVIEW = app('com.apple.Preview', 'Preview');
const FIGMA = app('com.figma.Desktop', 'Figma', 'EXAMPLETM1');
const SAFARI = app('com.apple.Safari', 'Safari');
const LEDGER = app('com.example.Ledgerline', 'Ledgerline', 'EXAMPLETM2');

const grant = (a: AppRef, level: 'see' | 'click' | 'type'): ComputerGrantSuggestion => ({
  type: 'muxcodeComputerGrant', bundleId: a.bundleId, teamId: a.teamId, level, destination: 'session',
});

function request(id: string, computer: Partial<ComputerAccessRequest> & { app: AppRef }): PermissionRequest {
  // Main's options (MAX_LEVEL click): see and click, up to the app's default ceiling.
  const c: ComputerAccessRequest = { asked: 'see', options: ['see', 'click'], reason: 'I need to read the Q4 berth schedule.', warnings: [], ...computer };
  return {
    requestId: id, toolName: 'mcp__muxcode-computer__request_access', displayName: 'Computer', toolUseId: `toolu_${id}`,
    title: `Let Claude control ${c.app.name}?`, input: { app: c.app.bundleId, level: c.asked, reason: c.reason },
    computer: c, suggestions: c.options.map((l) => grant(c.app, l)),
  };
}

beforeAll(() => {
  installDomShims();
  seedAccounts();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});
beforeEach(() => {
  resetSessionStore();
  // The helper runs and holds Accessibility: nothing stands in the way of a click (the tests below change it).
  useComputerStore.setState({
    state: {
      included: true, enabled: true, setupDone: true, helper: { phase: 'ready' }, screenRecording: 'granted', accessibility: 'granted',
      postEvents: 'granted', click: 'ready', muxcodeHolds: { screen: false, accessibility: false }, fuses: 'closed',
    },
    status: 'ready', busy: {},
  });
  const summary = {
    conversation: { id: CONV, projectId: 'proj-tempo', title: 'Import from calendar', cwd: '/Users/alex/Projects/tempo', segments: [] },
    status: 'awaiting', accountId: 'acc-claude',
  } as unknown as SessionSummary;
  useProjectsStore.setState({ summaries: [summary] });
});

function setup(requests: PermissionRequest[]) {
  const live: LiveSessionState = {
    conversationId: CONV, phase: 'requires_action', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: requests,
  };
  useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live } } });
  const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
  function Harness() {
    const pending = useSessionStore((s) => s.sessions[CONV]?.live?.pendingPermissions ?? []);
    return <PermissionPrompt conversationId={CONV} requests={pending} />;
  }
  render(<Harness />);
  return { respond, card: () => screen.getByTestId('computer-card') };
}

describe('the computer card', () => {
  it('says which app it is under the name: the bundle id and who signed it, so a name alone cannot pass for another app', () => {
    // "Build Preview" is a copy of an app under Messages' bundle id: the card must not let the name hide that.
    const impostor: AppRef = { bundleId: 'com.apple.MobileSMS', name: 'Build Preview', teamId: null, platform: false, signed: false, cdhash: 'ab'.repeat(20) };
    setup([request('c0', { app: impostor, unsigned: true })]);
    expect(screen.getByTestId('computer-card-identity').textContent).toBe('com.apple.MobileSMS · not signed');
    cleanup();
    setup([request('c1', { app: FIGMA })]);
    expect(screen.getByTestId('computer-card-identity').textContent).toBe('com.figma.Desktop · team EXAMPLETM1');
    cleanup();
    setup([request('c2', { app: PREVIEW })]);
    expect(screen.getByTestId('computer-card-identity').textContent).toBe('com.apple.Preview · Apple');
  });

  it('names the app, the session, the account and "for this session only", with Claude’s reason labelled as Claude’s', () => {
    const { card } = setup([request('c1', { app: PREVIEW })]);
    expect(card().getAttribute('role')).toBe('alertdialog');
    expect(card().getAttribute('data-app')).toBe('com.apple.Preview');
    expect(screen.getByText('Let Claude see Preview?')).toBeTruthy();
    const head = card().textContent ?? '';
    expect(head).toContain('Import from calendar');
    expect(head).toContain('claude');
    expect(head).toContain('for this session only');
    expect(head).toContain('Computer control');
    expect(head).toContain('In Claude’s words');
    expect(screen.getByTestId('computer-card-reason').textContent).toBe('I need to read the Q4 berth schedule.');
    // Main's title said "control"; the card words it by what Claude asked for.
    expect(head).not.toContain('Let Claude control Preview?');
  });

  it('draws See / Click / Type & keys: View only preselected and marked Claude asked; Click offered; Full control off in this version', () => {
    setup([request('c1', { app: PREVIEW })]);
    const see = screen.getByTestId('computer-option-see') as HTMLInputElement;
    const click = screen.getByTestId('computer-option-click') as HTMLInputElement;
    const type = screen.getByTestId('computer-option-type') as HTMLInputElement;
    expect(see.checked).toBe(true);
    expect(see.disabled).toBe(false);
    expect(click.disabled).toBe(false);
    expect(type.disabled).toBe(true);
    expect(within(screen.getByTestId('computer-row-see')).getByTestId('computer-card-asked').textContent).toBe('Claude asked');
    expect(screen.getByTestId('computer-row-click').textContent).toContain('Click and scroll, no typing');
    expect(screen.getByTestId('computer-row-type').textContent).toContain('Not in this version of MuxCode');
    expect(click.getAttribute('aria-label')).toBe('Click: Click and scroll, no typing');
    expect(screen.getByTestId('computer-card-allow').textContent).toContain('Allow viewing');
    expect(screen.getByTestId('computer-card-footnote').textContent).toContain('dashed border');
  });

  it('a Click request: Claude asked sits on Click, Click is what is given, and ↵ allows exactly the click grant', async () => {
    const { respond } = setup([request('c1', { app: FIGMA, asked: 'click' })]);
    expect(screen.getByText('Let Claude click in Figma?')).toBeTruthy();
    expect(within(screen.getByTestId('computer-row-click')).getByTestId('computer-card-asked')).toBeTruthy();
    expect((screen.getByTestId('computer-option-click') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('computer-card-allow').textContent).toContain('Allow clicking');
    expect(screen.getByTestId('computer-card-footnote').textContent).toContain('clay border');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    expect(respond).toHaveBeenCalledWith(CONV, 'c1', { behavior: 'allow', updatedPermissions: [grant(FIGMA, 'click')] });
  });

  it('the owner may give less than Claude asked: View only on a Click request sends the see grant', async () => {
    const { respond } = setup([request('c1', { app: FIGMA, asked: 'click' })]);
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-option-see'));
    });
    expect(screen.getByTestId('computer-card-allow').textContent).toContain('Allow viewing');
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-card-allow'));
    });
    expect(respond).toHaveBeenCalledWith(CONV, 'c1', { behavior: 'allow', updatedPermissions: [grant(FIGMA, 'see')] });
  });

  it('Click chosen while the helper has no Accessibility: the card says so, and its button asks for the helper’s — only while Click is chosen', async () => {
    const noAccess = { ...useComputerStore.getState().state!, accessibility: 'denied' as const, postEvents: 'denied' as const, click: 'accessibility' as const };
    // Main answers at once with the state as it is: the owner hasn't switched the helper on yet.
    const ask = vi.spyOn(api.computer, 'requestPermission').mockResolvedValue(noAccess);
    useComputerStore.setState({ state: noAccess });
    const { respond } = setup([request('c1', { app: FIGMA, asked: 'click' })]);
    const note = screen.getByTestId('computer-card-click-blocked');
    expect(note.getAttribute('data-blocker')).toBe('accessibility');
    expect(note.textContent).toContain('Clicking needs Accessibility, which MuxCode Computer Helper doesn’t have yet. Grant it to the helper — never to MuxCode.');
    await act(async () => {
      fireEvent.click(within(note).getByTestId('computer-card-click-blocked-grant'));
    });
    expect(ask).toHaveBeenCalledWith('accessibility');
    // The button answers nothing: the card still waits for Allow or Deny, and says so until the helper holds it.
    expect(respond).not.toHaveBeenCalled();
    expect(screen.getByTestId('computer-card-click-blocked')).toBeTruthy();
    // View only chosen: nothing about Accessibility, which looking doesn't need.
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-option-see'));
    });
    expect(screen.queryByTestId('computer-card-click-blocked')).toBeNull();
  });

  it('an older helper or open fuses: the card says clicking can’t happen, with nothing to grant', () => {
    useComputerStore.setState({ state: { ...useComputerStore.getState().state!, click: 'fuses' } });
    setup([request('c1', { app: FIGMA, asked: 'click' })]);
    const note = screen.getByTestId('computer-card-click-blocked');
    expect(note.textContent).toBe('This MuxCode can’t click: its Electron fuses aren’t closed. A packaged MuxCode closes them.');
    expect(within(note).queryByRole('button')).toBeNull();
  });

  it('an older main that offers See only: Click is not offered, whatever Claude asked', () => {
    setup([request('c1', { app: FIGMA, asked: 'click', options: ['see'] })]);
    expect((screen.getByTestId('computer-option-click') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('computer-option-see') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('computer-row-click').textContent).toContain('Not in this version of MuxCode');
  });

  it('↵ allows with exactly the request’s grant suggestion, never a plain allow', async () => {
    const { respond } = setup([request('c1', { app: PREVIEW })]);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(CONV, 'c1', { behavior: 'allow', updatedPermissions: [grant(PREVIEW, 'see')] });
  });

  it('esc denies', async () => {
    const { respond } = setup([request('c1', { app: PREVIEW })]);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(respond).toHaveBeenCalledWith(CONV, 'c1', { behavior: 'deny', message: 'The user denied this tool use.' });
  });

  it('the buttons answer the same way', async () => {
    const { respond } = setup([request('c1', { app: PREVIEW }), request('c2', { app: FIGMA })]);
    expect(screen.getByText('1 of 2')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-card-allow'));
    });
    expect(respond).toHaveBeenLastCalledWith(CONV, 'c1', { behavior: 'allow', updatedPermissions: [grant(PREVIEW, 'see')] });
  });

  it('↵ on a focused option allows that option', async () => {
    const { respond } = setup([request('c1', { app: PREVIEW })]);
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('computer-option-see'), { key: 'Enter' });
    });
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(CONV, 'c1', { behavior: 'allow', updatedPermissions: [grant(PREVIEW, 'see')] });
  });

  it('with nothing to give, Allow is off and ↵ does nothing; esc still denies', async () => {
    const { respond } = setup([request('c1', { app: PREVIEW, options: [] })]);
    expect((screen.getByTestId('computer-card-allow') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    expect(respond).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(respond).toHaveBeenCalledWith(CONV, 'c1', { behavior: 'deny', message: 'The user denied this tool use.' });
  });

  it('a browser explains its default ceiling and that a rule or bypass can allow more', () => {
    setup([request('c1', { app: SAFARI, options: ['see'], ceiling: { level: 'see', category: 'browser' } })]);
    expect(screen.getByTestId('computer-row-click').textContent).toContain('Browsers stop at See');
    expect(screen.getByTestId('computer-row-type').textContent).toContain('Browsers stop at See');
    expect(screen.getByText('A standing rule in Settings › Computer control, or bypass mode, can allow more.')).toBeTruthy();
  });

  it('a finance app carries the owner’s warning (it is allowed, not blocked), clicking included', () => {
    setup([request('c1', { app: LEDGER, asked: 'click', warnings: ['This is a finance/trading app: Claude could place trades or move money'] })]);
    const warnings = screen.getByTestId('computer-card-warnings');
    expect(warnings.textContent).toBe('This is a finance/trading app: Claude could place trades or move money');
    expect((screen.getByTestId('computer-option-see') as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByTestId('computer-option-click') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('computer-card-allow').textContent).toContain('Allow clicking');
  });

  it('an unsigned app says MuxCode can’t tell it from an impostor', () => {
    setup([request('c1', { app: PREVIEW, unsigned: true })]);
    expect(screen.getByTestId('computer-card-warnings').textContent).toContain('isn’t signed by a developer: MuxCode can’t tell it from an impostor.');
  });

  it('says what stays blocked whatever is chosen', () => {
    setup([request('c1', { app: PREVIEW })]);
    const line = screen.getByTestId('computer-card-blocked').textContent ?? '';
    expect(line).toContain('Blocked whatever you choose:');
    for (const part of ['other apps', 'password fields', '⌘Q', '⌘Tab', '⌘Space', 'MuxCode itself']) expect(line).toContain(part);
  });

  it('in Mission Control’s inbox the same card answers through onDecide with the grant', () => {
    const onDecide = vi.fn();
    render(
      <PermissionCard
        request={request('c9', { app: PREVIEW })}
        conversationId={CONV}
        waiting={1}
        busy={false}
        planText=""
        variant="inbox"
        keys={{ allow: 'a', deny: 'd' }}
        onDecide={onDecide}
        onKeepPlanning={() => {}}
      />,
    );
    expect(screen.getByTestId('inbox-action-card').getAttribute('data-kind')).toBe('computer');
    fireEvent.click(screen.getByTestId('computer-card-allow'));
    expect(onDecide).toHaveBeenCalledWith({ behavior: 'allow', updatedPermissions: [grant(PREVIEW, 'see')] });
    fireEvent.click(screen.getByTestId('computer-card-deny'));
    expect(onDecide).toHaveBeenLastCalledWith({ behavior: 'deny', message: 'The user denied this tool use.' });
  });
});
