// @vitest-environment jsdom
// Session header Model & effort picker — the Ultracode choice (ULTRA_SPEC A4/A5; DESIGN §6.1). Ultracode is the top stop of the Effort
// dragger, not a switch beside it: the thumb reaches it only on an xhigh-capable model (ultracode = xhigh effort + workflow
// orchestration, @shared/effort supportsUltracode) and skips it with a reason otherwise, and landing on it stores both pieces of state
// (sessionStore.setEffortChoice -> api.conversations.setEffort 'xhigh' + setUltracode true). The header pill then reads "Ultracode".
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountModel, Conversation, LiveSessionState } from '@shared/models';
import { ModelEffortPicker } from '../../../../src/renderer/src/components/session/ModelEffortPicker';
import { api } from '../../../../src/renderer/src/lib/api';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { ACCOUNTS, HARBOR, installDomShims, resetSessionStore } from './fixtures';

const CONV = 'conv-1';

const XHIGH: AccountModel[] = [{ value: 'opus', displayName: 'Opus', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }];
const NO_XHIGH: AccountModel[] = [
  { value: 'base', displayName: 'Base', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
  { value: 'haiku', displayName: 'Haiku' },   // no effort at all
];

const accountWith = (models: AccountModel[]): Account => ({ ...ACCOUNTS.claude, models });
const liveWith = (model: string): LiveSessionState =>
  ({ conversationId: CONV, phase: 'idle', mode: 'chat', accountId: ACCOUNTS.claude.id, permissionMode: 'default', pendingPermissions: [], model });

beforeAll(installDomShims);
beforeEach(() => resetSessionStore());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const conversationWith = (extra: Partial<Conversation> = {}): Conversation => ({
  id: CONV, projectId: 'p1', title: 'Header', cwd: HARBOR, createdAt: 0, updatedAt: 0, permissionMode: 'default', segments: [], origin: 'app',
  ...extra,
});

/** The session as the store holds it, so setEffortChoice knows what ultracode is now (an open session). */
function seedSession(conversation: Conversation): void {
  useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, conversation } } });
}

/** Open the Model & effort popover and return its Effort control. */
async function openEffortControl(models: AccountModel[], model: string, conversation?: Conversation): Promise<HTMLElement> {
  render(<ModelEffortPicker conversationId={CONV} conversation={conversation} account={accountWith(models)} live={liveWith(model)} />);
  const trigger = screen.getByTestId('session-model');
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
  });
  return screen.findByTestId('effort-control');
}

/** The stops of the Effort dragger, in order: Default · Low · Medium · High · Extra high · Max · Ultracode. */
const STOPS = ['default', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'] as const;
const stop = (group: HTMLElement, choice: string) => group.querySelector<HTMLElement>(`[data-effort="${choice}"]`)!;

/** The popover's 312 px track, which jsdom would otherwise measure as 0 wide; the stops span it minus the 14 px thumb. */
const TRACK = { left: 100, width: 312 };
const stopX = (i: number) => TRACK.left + 7 + i * ((TRACK.width - 14) / 6);

/** Drag the thumb onto stop `i` (a pointer press on the track is the same gesture, minus the moves). */
async function dragTo(group: HTMLElement, choice: (typeof STOPS)[number]): Promise<void> {
  const track = within(group).getByTestId('effort-track');
  track.getBoundingClientRect = () =>
    ({ ...TRACK, top: 0, bottom: 20, height: 20, right: TRACK.left + TRACK.width, x: TRACK.left, y: 0, toJSON: () => ({}) }) as DOMRect;
  await act(async () => {
    fireEvent.pointerDown(track, { button: 0, pointerId: 1, clientX: stopX(STOPS.indexOf(choice)) });
    fireEvent.pointerUp(track, { pointerId: 1 });
  });
}

describe('the "specific model…" entry (Feature 2)', () => {
  it('reveals an input and submits a trimmed model id via setModel (Enter)', async () => {
    const setModel = vi.spyOn(api.conversations, 'setModel').mockResolvedValue(undefined);
    render(<ModelEffortPicker conversationId={CONV} account={accountWith(XHIGH)} live={liveWith('opus')} />);
    const trigger = screen.getByTestId('session-model');
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(trigger);
    });
    // The bottom row reveals a text input for a model id the catalog does not advertise.
    await act(async () => fireEvent.click(await screen.findByTestId('specific-model-open')));
    const input = screen.getByLabelText('Model id') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  claude-opus-4-8  ' } });
    await act(async () => fireEvent.keyDown(input, { key: 'Enter' }));
    expect(setModel).toHaveBeenCalledWith(CONV, 'claude-opus-4-8');   // trimmed, passed verbatim to --model
  });

  it('shows the specific model it runs — its exact catalog name, else the id as typed — never a same-family entry', async () => {
    const lineup: AccountModel[] = [
      { value: 'default', displayName: 'Default (recommended)' },
      { value: 'opus[1m]', displayName: 'Opus (1M context)', description: 'Opus 5 with 1M context' },
      { value: 'sonnet', displayName: 'Sonnet' },
    ];
    const conversation: Conversation = {
      id: CONV, projectId: 'p1', title: 'Header', cwd: HARBOR, createdAt: 0, updatedAt: 0, permissionMode: 'default', segments: [], origin: 'app',
      model: 'claude-opus-4-8',
    };
    const view = render(<ModelEffortPicker conversationId={CONV} conversation={conversation} account={accountWith(lineup)} live={liveWith('claude-opus-4-8')} />);
    const trigger = screen.getByTestId('session-model');
    expect(trigger.textContent).toMatch(/^claude-opus-4-8/);   // not "Opus (1M context)": that entry is Opus 5
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(trigger);
    });
    await screen.findByTestId('model-effort-popover');
    const modelRadios = () => within(screen.getByRole('radiogroup', { name: 'Model' }));
    expect(modelRadios().queryAllByRole('radio', { checked: true })).toEqual([]);

    // Once the catalog lists it (the probe merges list_models), the pill and the checked entry use its name.
    const listed = [...lineup, { value: 'claude-opus-4-8', displayName: 'Opus 4.8' }];
    view.rerender(<ModelEffortPicker conversationId={CONV} conversation={conversation} account={accountWith(listed)} live={liveWith('claude-opus-4-8')} />);
    expect(screen.getByTestId('session-model').textContent).toMatch(/^Opus 4\.8/);
    expect(modelRadios().getByRole('radio', { checked: true }).textContent).toContain('Opus 4.8');
  });
});

describe('the Ultracode choice', () => {
  it('is the top stop of the Effort dragger, reachable on an xhigh-capable model', async () => {
    const group = await openEffortControl(XHIGH, 'opus');
    expect(screen.queryByRole('switch', { name: 'Ultracode' })).toBeNull();   // no separate toggle any more
    const track = within(group).getByTestId('effort-track');
    expect([...track.querySelectorAll<HTMLElement>('[data-effort]')].map((s) => s.dataset.effort)).toEqual([...STOPS]);
    expect(stop(group, 'ultracode').dataset.enabled).toBe('true');
    // One control, one tab stop: the thumb, which carries the slider's aria.
    expect(within(group).getByRole('slider', { name: 'Effort' })).toBe(within(group).getByTestId('effort-thumb'));
  });

  it('dragging onto it stores xhigh AND ultracode on, and the pill reads "Ultracode"', async () => {
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const conversation = conversationWith({ effort: 'high' });
    seedSession(conversation);
    const group = await openEffortControl(XHIGH, 'opus', conversation);

    await dragTo(group, 'ultracode');
    // MuxCode runs ultracode at xhigh (§5.8, TF 5.10): the stored level agrees with it, so turning ultracode off later leaves a sensible one.
    expect(setEffort).toHaveBeenCalledWith(CONV, 'xhigh');
    expect(setUltracode).toHaveBeenCalledWith(CONV, true);

    cleanup();
    render(<ModelEffortPicker conversationId={CONV} conversation={conversationWith({ effort: 'xhigh', ultracode: true })} account={accountWith(XHIGH)} live={liveWith('opus')} />);
    expect(screen.getByTestId('session-model').textContent).toContain('· Ultracode');
    expect(screen.getByTestId('session-model').textContent).not.toContain('Extra high');
  });

  it('parks the thumb on it while it is on, names it above the track and explains it below', async () => {
    const group = await openEffortControl(XHIGH, 'opus', conversationWith({ effort: 'xhigh', ultracode: true }));
    const thumb = within(group).getByTestId('effort-thumb');
    expect(thumb.dataset.value).toBe('ultracode');
    expect(thumb.getAttribute('aria-valuetext')).toBe('Ultracode');
    expect(within(group).getByTestId('effort-value').textContent).toBe('Ultracode');
    // Only then does it shimmer (DESIGN §6.1): the filled track, the thumb and the value label.
    expect(within(group).getByTestId('effort-fill').className).toContain('sheen-fill');
    expect(screen.getByTestId('session-effort-note').textContent).toBe('Ultracode runs Extra high effort with workflow orchestration.');
  });

  it('dragging back to a level turns ultracode off and sets that level', async () => {
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const conversation = conversationWith({ effort: 'xhigh', ultracode: true });
    seedSession(conversation);
    const group = await openEffortControl(XHIGH, 'opus', conversation);

    await dragTo(group, 'medium');
    expect(setUltracode).toHaveBeenCalledWith(CONV, false);
    expect(setEffort).toHaveBeenCalledWith(CONV, 'medium');
  });

  it('leaves ultracode alone when it is already off', async () => {
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const conversation = conversationWith({ effort: 'high' });
    seedSession(conversation);
    const group = await openEffortControl(XHIGH, 'opus', conversation);

    await dragTo(group, 'low');
    expect(setEffort).toHaveBeenCalledWith(CONV, 'low');
    expect(setUltracode).not.toHaveBeenCalled();
  });

  it('is drawn but skipped on a model without xhigh: the thumb stops at the last level it accepts', async () => {
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const group = await openEffortControl(NO_XHIGH, 'base');
    expect(stop(group, 'ultracode').dataset.enabled).toBe('false');
    expect(stop(group, 'xhigh').dataset.enabled).toBe('false');

    await dragTo(group, 'ultracode');
    expect(setUltracode).not.toHaveBeenCalledWith(CONV, true);   // the gesture cannot turn ultracode on here
    expect(setEffort).toHaveBeenCalledWith(CONV, 'high');   // High is where the thumb can stand, so that is where it lands
    expect(within(group).getByTestId('effort-thumb').getAttribute('aria-valuemax')).toBe('3');   // four reachable stops, not seven
  });

  it('exposes the reason on the Ultracode stop it cannot reach', async () => {
    const group = await openEffortControl(NO_XHIGH, 'base');
    // The stop stays visible, dimmed, and names itself and its reason on hover (DESIGN §6.1).
    await act(async () => {
      fireEvent.pointerEnter(stop(group, 'ultracode'));
      fireEvent.focus(stop(group, 'ultracode'));
    });
    await waitFor(() => expect(screen.getByText('Needs an xhigh-capable model')).toBeTruthy());
  });

  it('never parks the thumb on a stored ultracode preference on an xhigh-incapable model', async () => {
    const group = await openEffortControl(NO_XHIGH, 'base', conversationWith({ model: 'base', effort: 'xhigh', ultracode: true }));
    expect(within(group).getByTestId('effort-thumb').dataset.value).toBe('high');   // xhigh clamped down; Ultracode stays out of reach
    expect(within(group).getByTestId('effort-fill').className).not.toContain('sheen');
    expect(screen.getByTestId('session-model').textContent).not.toContain('Ultracode');
  });
});
