// @vitest-environment jsdom
// The toolbar's Computer chip, its popover and the banner under the toolbar (plan §6.2, Direction B b-chip): every phase — off (with the
// way to set up), idle, waiting for a card, viewing (never worded as "controlling"), controlling, paused — the split Stop, taking an app
// back, the refused-app row, the session switch, the double-Esc hint only when the helper can watch the keyboard, what stands in the way
// of a click (the helper's Accessibility, with its button), and no chip at all in a build without the helper. Placeholder apps only.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppRef, ComputerGrant, ComputerSessionState, ComputerState } from '@shared/computer';
import type { PermissionRequest } from '@shared/models';
import { ComputerBanner, ComputerIndicator } from '../../../../src/renderer/src/components/session/ComputerIndicator';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { resetComputerIcons, useComputerStore } from '../../../../src/renderer/src/state/computerStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { installDomShims } from '../session/fixtures';

const CONV = 'conv-chip';
const app = (bundleId: string, name: string): AppRef => ({ bundleId, name, teamId: null, platform: true, signed: true });
const PREVIEW = app('com.apple.Preview', 'Preview');
const CALENDAR = app('com.apple.iCal', 'Calendar');
const FIGMA = { ...app('com.figma.Desktop', 'Figma'), teamId: 'EXAMPLETM1', platform: false };
const ONEPASSWORD = { ...app('com.1password.1password', '1Password'), teamId: 'EXAMPLETM3', platform: false };
const g = (a: AppRef, level: ComputerGrant['level'], by: ComputerGrant['by'] = 'owner'): ComputerGrant => ({ app: a, level, by, at: 0 });

const READY: ComputerState = {
  included: true, enabled: true, setupDone: true, helper: { phase: 'ready', version: '0.1.0', build: 'release' },
  screenRecording: 'granted', accessibility: 'denied', muxcodeHolds: { screen: false, accessibility: false }, fuses: 'open',
};

const session = (over: Partial<ComputerSessionState>): ComputerSessionState => ({ connected: true, grants: [], phase: 'idle', holdsLock: false, actions: 0, ...over });
const VIEWING = session({ phase: 'viewing', action: 'Taking a screenshot of Preview', grants: [g(PREVIEW, 'see'), g(CALENDAR, 'see', 'rule')] });
const CONTROLLING = session({
  phase: 'controlling', holdsLock: true, action: 'Clicking “Continue” in Figma', actions: 18,
  grants: [g(FIGMA, 'click'), g(PREVIEW, 'see')], refused: [{ app: ONEPASSWORD, reason: 'passwords' }],
});

const card: PermissionRequest = {
  requestId: 'c1', toolName: 'mcp__muxcode-computer__request_access', toolUseId: 'toolu_c1', input: {},
  computer: { app: PREVIEW, asked: 'see', options: ['see'], reason: 'Read it.', warnings: [] },
};

beforeAll(installDomShims);
beforeEach(() => {
  resetComputerIcons();
  useComputerStore.setState({ state: READY, status: 'ready', busy: {} });
  useAppStore.setState({ settings: { ...useAppStore.getState().settings!, computerControl: true, computerSetupDone: true } as never });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

function chip(props: Partial<Parameters<typeof ComputerIndicator>[0]> = {}) {
  return render(
    <TooltipProvider>
      <ComputerIndicator conversationId={CONV} enabled computer={session({})} pending={[]} running {...props} />
    </TooltipProvider>,
  );
}
const trigger = () => screen.getByTestId('computer-chip');
async function open(): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.pointerDown(trigger(), { button: 0, ctrlKey: false });
    fireEvent.click(trigger());
  });
  return screen.findByTestId('computer-popover');
}

describe('the Computer chip', () => {
  it('off: a muted chip; the popover explains the feature (see and click, no typing yet) and offers setup when it isn’t set up', async () => {
    useComputerStore.setState({ state: { ...READY, setupDone: false, helper: { phase: 'off', install: 'missing' }, screenRecording: 'unknown' } });
    const navigate = vi.spyOn(useUiStore.getState(), 'navigate');
    chip({ enabled: false, computer: undefined });
    expect(trigger().getAttribute('data-phase')).toBe('off');
    expect(trigger().className).toContain('border-dashed');
    expect(trigger().getAttribute('aria-label')).toBe('Computer control: off');
    const pop = await open();
    expect(pop.textContent).toContain('Claude can see and click in the apps you allow, after asking you each time. It can’t type yet.');
    expect(within(pop).getByRole('switch').getAttribute('data-disabled')).toBe('');
    expect(pop.textContent).toContain('Set up computer control first.');
    expect(within(pop).getByTestId('computer-open-setup').textContent).toBe('Set up computer control…');
    fireEvent.click(within(pop).getByTestId('computer-open-setup'));
    expect(navigate).toHaveBeenCalledWith({ name: 'computerSetup' });
  });

  it('halfway through setup, the popover says exactly what is left — never "Set up computer control first"', async () => {
    const navigate = vi.spyOn(useUiStore.getState(), 'navigate');
    // The helper is installed and running; Screen Recording is the one step left.
    useComputerStore.setState({ state: { ...READY, setupDone: false, helper: { phase: 'ready', install: 'current' }, screenRecording: 'denied' } });
    chip({ enabled: false, computer: undefined });
    let pop = await open();
    expect(pop.textContent).toContain('Finish setup: one step left — Screen Recording for the helper.');
    expect(pop.textContent).not.toContain('Set up computer control first');
    expect(within(pop).getByRole('switch').getAttribute('data-disabled')).toBe('');
    expect(within(pop).getByTestId('computer-open-setup').textContent).toBe('Finish setup…');
    fireEvent.click(within(pop).getByTestId('computer-open-setup'));
    expect(navigate).toHaveBeenCalledWith({ name: 'computerSetup' });
    cleanup();

    // Installed but not running (Screen Recording unknown): the same one step.
    useComputerStore.setState({ state: { ...READY, setupDone: false, helper: { phase: 'off', install: 'current' }, screenRecording: 'unknown' } });
    chip({ enabled: false, computer: undefined });
    pop = await open();
    expect(pop.textContent).toContain('Finish setup: one step left — Screen Recording for the helper.');
    cleanup();

    // Screen Recording is on and main is recording setup as done (the moment in between): no step, one click.
    useComputerStore.setState({ state: { ...READY, setupDone: false, helper: { phase: 'ready', install: 'current' }, screenRecording: 'granted' } });
    chip({ enabled: false, computer: undefined });
    pop = await open();
    expect(pop.textContent).toContain('Finish setup: Screen Recording is on — one click left.');
    expect(pop.textContent).not.toContain('Set up computer control first');
  });

  it('set up as soon as the helper holds Screen Recording (no test screenshot): the session switch is live, nothing about setup', async () => {
    useComputerStore.setState({ state: { ...READY, setupDone: true, screenRecording: 'granted' } });
    chip({ enabled: false, computer: undefined });
    const pop = await open();
    expect(within(pop).getByRole('switch').hasAttribute('data-disabled')).toBe(false);
    expect(pop.textContent).not.toMatch(/Set up computer control|Finish setup/);
    expect(within(pop).queryByTestId('computer-open-setup')).toBeNull();
  });

  it('off after setup: the switch turns it on for this session', async () => {
    const setComputer = vi.spyOn(api.conversations, 'setComputer').mockResolvedValue(undefined);
    chip({ enabled: false, computer: undefined });
    const pop = await open();
    const sw = within(within(pop).getByTestId('computer-session-switch')).getByRole('switch');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      fireEvent.click(sw);
    });
    expect(setComputer).toHaveBeenCalledWith(CONV, true);
  });

  it('idle: "Computer", no Stop; a running session that hasn’t restarted yet says so', async () => {
    chip({ computer: session({ connected: false }) });
    expect(trigger().getAttribute('data-phase')).toBe('idle');
    expect(screen.queryByTestId('computer-chip-stop')).toBeNull();
    const pop = await open();
    expect(within(pop).getByTestId('computer-popover-headline').textContent).toBe('Computer control is on');
    expect(within(pop).getByTestId('computer-popover-status').textContent).toBe('Turns on when the current task finishes.');
  });

  it('waiting: a computer card is pending, so the chip carries the warn dot', async () => {
    chip({ pending: [card] });
    expect(trigger().getAttribute('data-phase')).toBe('waiting');
    expect(screen.getByTestId('computer-chip-waiting')).toBeTruthy();
    expect(trigger().getAttribute('aria-label')).toBe('Computer control: waiting for you');
    const pop = await open();
    expect(within(pop).getByTestId('computer-popover-headline').textContent).toBe('Claude asked to use an app');
  });

  it('viewing: "Viewing", a Stop half, and nothing anywhere says controlling', async () => {
    chip({ computer: VIEWING });
    expect(trigger().getAttribute('data-phase')).toBe('viewing');
    expect(trigger().textContent).toContain('Viewing');
    expect(trigger().getAttribute('aria-label')).toBe('Computer control: viewing, Calendar see, Preview see');
    expect(screen.getByTestId('computer-chip-stop')).toBeTruthy();
    const pop = await open();
    expect(within(pop).getByTestId('computer-popover-headline').textContent).toBe('Claude can see Calendar and Preview');
    expect(pop.textContent).toContain('Screenshots only: Claude can’t click or type.');
    expect(pop.textContent).toContain('by your rule');
    expect(pop.textContent).not.toMatch(/controlling|One session controls/);
    expect(document.body.textContent).not.toMatch(/controlling/i);
  });

  it('controlling: the popover lists what the session may do, the refused app and its never reason, and a full Stop', async () => {
    const stop = vi.spyOn(api.computer, 'stop').mockResolvedValue(undefined);
    chip({ computer: CONTROLLING });
    expect(trigger().getAttribute('aria-label')).toBe('Computer control: controlling, Figma click, Preview see');
    const pop = await open();
    expect(within(pop).getByTestId('computer-popover-headline').textContent).toBe('Claude is controlling your Mac');
    expect(pop.textContent).toContain('Clicking “Continue” in Figma. Your screen has a clay border until this stops.');
    const table = within(pop).getByRole('table', { name: 'What this session may do' });
    expect(within(table).getAllByRole('row').map((r) => r.textContent?.trim())).toEqual([
      'This session maySeeClickTypeTake back', 'Figma', 'Preview', '1PasswordNever: password managers',
    ]);
    expect(pop.textContent).toContain('One session controls your Mac at a time, across all your accounts.');
    await act(async () => {
      fireEvent.click(within(pop).getByTestId('computer-popover-stop'));
    });
    expect(stop).toHaveBeenCalledWith(CONV);
  });

  it('the Stop half of the chip stops this session', async () => {
    const stop = vi.spyOn(api.computer, 'stop').mockResolvedValue(undefined);
    chip({ computer: CONTROLLING });
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-chip-stop'));
    });
    expect(stop).toHaveBeenCalledWith(CONV);
  });

  it('✕ takes one app back', async () => {
    const revoke = vi.spyOn(api.computer, 'revokeApp').mockResolvedValue(undefined);
    chip({ computer: CONTROLLING });
    const pop = await open();
    await act(async () => {
      fireEvent.click(within(pop).getByTestId('computer-revoke-com.figma.Desktop'));
    });
    expect(revoke).toHaveBeenCalledWith(CONV, 'com.figma.Desktop');
    expect(within(pop).getByTestId('computer-revoke-com.figma.Desktop').getAttribute('aria-label')).toBe('Take back Figma');
  });

  it('paused: the chip and the popover say Claude is waiting for the owner', async () => {
    chip({ computer: { ...CONTROLLING, phase: 'paused' } });
    expect(trigger().getAttribute('data-phase')).toBe('paused');
    expect(trigger().textContent).toContain('Paused');
    const pop = await open();
    expect(within(pop).getByTestId('computer-popover-headline').textContent).toBe('Paused while you use the Mac');
    expect(pop.textContent).toContain('Claude waits until you’ve stopped using your Mac for 2 seconds.');
  });

  it('the Stop shows "esc esc" only when the helper can watch the keyboard (Accessibility granted)', async () => {
    chip({ computer: CONTROLLING });
    let pop = await open();
    expect(within(pop).getByTestId('computer-popover-stop').textContent).toBe('Stop Claude');
    cleanup();
    useComputerStore.setState({ state: { ...READY, accessibility: 'granted' } });
    chip({ computer: CONTROLLING });
    pop = await open();
    expect(within(pop).getByTestId('computer-popover-stop').textContent).toBe('Stop Claudeesc esc');
  });

  it('a session that may click, and a helper without Accessibility: the popover says so with the button, which asks for the helper only', async () => {
    const ask = vi.spyOn(api.computer, 'requestPermission').mockResolvedValue({ ...READY, click: 'accessibility' });
    useComputerStore.setState({ state: { ...READY, click: 'accessibility' } });
    chip({ computer: CONTROLLING });
    const pop = await open();
    const note = within(pop).getByTestId('computer-popover-click-blocked');
    expect(note.getAttribute('data-blocker')).toBe('accessibility');
    expect(note.textContent).toContain('Clicking needs Accessibility, which MuxCode Computer Helper doesn’t have yet. Grant it to the helper — never to MuxCode.');
    await act(async () => {
      fireEvent.click(within(note).getByTestId('computer-popover-click-blocked-grant'));
    });
    expect(ask).toHaveBeenCalledWith('accessibility');
    expect(within(note).getByTestId('computer-popover-click-blocked-grant').textContent).toBe('Grant Accessibility to the helper');
  });

  it('no Accessibility note when clicks can go, or when the session may only look', async () => {
    useComputerStore.setState({ state: { ...READY, accessibility: 'granted', click: 'ready' } });
    chip({ computer: CONTROLLING });
    let pop = await open();
    expect(within(pop).queryByTestId('computer-popover-click-blocked')).toBeNull();
    cleanup();
    useComputerStore.setState({ state: { ...READY, click: 'accessibility' } });
    chip({ computer: VIEWING });
    pop = await open();
    expect(within(pop).queryByTestId('computer-popover-click-blocked')).toBeNull();
  });

  it('a build without the helper shows no chip', () => {
    useComputerStore.setState({ state: { ...READY, included: false } });
    chip({});
    expect(screen.queryByTestId('computer-chip')).toBeNull();
  });
});

describe('the banner under the toolbar', () => {
  it('shows while the session views, in viewing words, with Stop', async () => {
    const stop = vi.spyOn(api.computer, 'stop').mockResolvedValue(undefined);
    render(<ComputerBanner conversationId={CONV} computer={VIEWING} />);
    const banner = screen.getByTestId('computer-banner');
    expect(banner.getAttribute('data-phase')).toBe('viewing');
    expect(banner.textContent).toContain('Claude can see Calendar and Preview in this session');
    expect(banner.textContent).toContain('· taking a screenshot of Preview');
    expect(banner.textContent).not.toMatch(/controlling/i);
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-banner-stop'));
    });
    expect(stop).toHaveBeenCalledWith(CONV);
  });

  it('controlling and paused have their own words; idle shows nothing', () => {
    const { rerender } = render(<ComputerBanner conversationId={CONV} computer={CONTROLLING} />);
    expect(screen.getByTestId('computer-banner').textContent).toContain('This session is controlling your Mac');
    rerender(<ComputerBanner conversationId={CONV} computer={{ ...CONTROLLING, phase: 'paused' }} />);
    expect(screen.getByTestId('computer-banner').textContent).toContain('This session is paused while you use the Mac');
    rerender(<ComputerBanner conversationId={CONV} computer={session({})} />);
    expect(screen.queryByTestId('computer-banner')).toBeNull();
  });
});
