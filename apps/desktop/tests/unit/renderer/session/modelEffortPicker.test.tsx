// @vitest-environment jsdom
// Session header Model & effort picker — the Ultracode switch (DESIGN §6.1). Ultracode is a switch beside the Effort dragger, not a stop on
// it: it runs at whatever level is picked, is enabled only on an xhigh-capable model (@shared/effort supportsUltracode) and disabled with
// a reason otherwise. A level never touches it; the pill reads "Opus · High · Ultracode" while it is on.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountModel, Conversation, LiveSessionState } from '@shared/models';
import { supportedLevelsFor } from '@shared/effort';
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

/** The stops of the Effort dragger, in order: Default · Low · Medium · High · Extra high · Max. */
const STOPS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const stop = (group: HTMLElement, choice: string) => group.querySelector<HTMLElement>(`[data-effort="${choice}"]`)!;

/** The popover's 312 px track, which jsdom would otherwise measure as 0 wide; the stops span it minus the 14 px thumb. */
const TRACK = { left: 100, width: 312 };
const stopX = (i: number) => TRACK.left + 7 + i * ((TRACK.width - 14) / 5);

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

/** The popover's Ultracode switch. */
const ultraSwitch = () => screen.getByRole('switch', { name: 'Ultracode' });

describe('the Ultracode switch', () => {
  it('sits beside the Effort dragger, which has no Ultracode stop', async () => {
    const group = await openEffortControl(XHIGH, 'opus');
    const track = within(group).getByTestId('effort-track');
    expect([...track.querySelectorAll<HTMLElement>('[data-effort]')].map((s) => s.dataset.effort)).toEqual([...STOPS]);
    expect(ultraSwitch().getAttribute('aria-checked')).toBe('false');
    expect((ultraSwitch() as HTMLButtonElement).disabled).toBe(false);
    // One slider, one tab stop: the thumb, which carries the slider's aria.
    expect(within(group).getByRole('slider', { name: 'Effort' })).toBe(within(group).getByTestId('effort-thumb'));
  });

  it('turns ultracode on with setUltracode alone: the level is not touched', async () => {
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const conversation = conversationWith({ effort: 'high' });
    seedSession(conversation);
    await openEffortControl(XHIGH, 'opus', conversation);

    await act(async () => fireEvent.click(ultraSwitch()));
    expect(setUltracode).toHaveBeenCalledWith(CONV, true);
    expect(setEffort).not.toHaveBeenCalled();
  });

  it('turns it off the same way', async () => {
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const conversation = conversationWith({ effort: 'medium', ultracode: true });
    seedSession(conversation);
    await openEffortControl(XHIGH, 'opus', conversation);
    expect(ultraSwitch().getAttribute('aria-checked')).toBe('true');

    await act(async () => fireEvent.click(ultraSwitch()));
    expect(setUltracode).toHaveBeenCalledWith(CONV, false);
    expect(setEffort).not.toHaveBeenCalled();
  });

  it('picking a level sets only that level: ultracode stays on', async () => {
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const conversation = conversationWith({ effort: 'xhigh', ultracode: true });
    seedSession(conversation);
    const group = await openEffortControl(XHIGH, 'opus', conversation);

    await dragTo(group, 'medium');
    expect(setEffort).toHaveBeenCalledWith(CONV, 'medium');
    expect(setUltracode).not.toHaveBeenCalled();
  });

  it('keeps the level in the pill and sheens "Ultracode" while it is on', async () => {
    const group = await openEffortControl(XHIGH, 'opus', conversationWith({ effort: 'high', ultracode: true }));
    const pill = screen.getByTestId('session-model');
    expect(pill.textContent).toBe('Opus · High · Ultracode');
    expect(screen.getByTestId('session-model-ultracode').className).toContain('sheen-text');
    // The dragger still shows the level, plainly; the switch and its label carry the sheen.
    expect(within(group).getByTestId('effort-value').textContent).toBe('High');
    expect(within(group).getByTestId('effort-fill').className).not.toContain('sheen');
    expect(within(screen.getByTestId('session-effort')).getByTestId('ultracode-label').className).toContain('sheen-text');
    expect(screen.getByTestId('session-effort-note').textContent).toBe('Deep reasoning for complex work');
    expect(screen.getByTestId('session-ultracode-note').textContent).toBe('Ultracode: Workflow orchestration at any effort level.');
  });

  it('shows no sheen or Ultracode in the pill while it is off', async () => {
    await openEffortControl(XHIGH, 'opus', conversationWith({ effort: 'high' }));
    expect(screen.getByTestId('session-model').textContent).toBe('Opus · High');
    expect(screen.queryByTestId('session-ultracode-note')).toBeNull();
    expect(screen.getByTestId('ultracode-label').className).not.toContain('sheen');
  });

  it('is disabled with its reason on a model without xhigh, and the dragger still works', async () => {
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const group = await openEffortControl(NO_XHIGH, 'base');
    expect((ultraSwitch() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.pointerEnter(screen.getByTestId('ultracode-switch-row'));
      fireEvent.focus(screen.getByTestId('ultracode-switch-row'));
    });
    await waitFor(() => expect(screen.getByText('Needs an xhigh-capable model')).toBeTruthy());

    await act(async () => fireEvent.click(ultraSwitch()));
    expect(setUltracode).not.toHaveBeenCalled();
    await dragTo(group, 'max');
    expect(setEffort).toHaveBeenCalledWith(CONV, 'high');   // the last level the model accepts
    expect(within(group).getByTestId('effort-thumb').getAttribute('aria-valuemax')).toBe('3');   // four reachable stops, not six
  });

  it('shows a stored ultracode preference on an xhigh-incapable model as off, with no pill suffix', async () => {
    await openEffortControl(NO_XHIGH, 'base', conversationWith({ model: 'base', effort: 'xhigh', ultracode: true }));
    expect(ultraSwitch().getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('session-model').textContent).toBe('Base · High');   // xhigh clamped down to what Base accepts
    expect(screen.queryByTestId('session-ultracode-note')).toBeNull();
  });

  it('on a Codex session reads agentSettings.codex, has no Ultracode switch and never offers `ultra`', async () => {
    // main may hand the CLI's list through as it came: `ultra` is no EffortLevel (TF 13.8).
    const models = [{ value: 'gpt-5-codex', displayName: 'GPT-5 Codex', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'ultra'], isDefault: true }] as unknown as AccountModel[];
    vi.spyOn(api.conversations, 'listModels').mockResolvedValue(models);
    const conversation = conversationWith({ agentSettings: { codex: { effort: 'high' } } });
    render(<ModelEffortPicker conversationId={CONV} conversation={conversation} account={accountWith(models)} provider="codex" />);
    expect(screen.getByTestId('session-model').textContent).toContain('GPT-5 Codex · High');
    const trigger = screen.getByTestId('session-model');
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(trigger);
    });
    expect(supportedLevelsFor(models, 'gpt-5-codex')).toEqual(['low', 'high']);
    expect(within(await screen.findByTestId('model-effort-popover')).queryByRole('switch')).toBeNull();
    expect(screen.getByTestId('specific-model-open')).toBeTruthy();
  });

  it('is not rendered for a Grok session (Claude Code\'s own, PROVIDER_CAPS)', async () => {
    render(<ModelEffortPicker conversationId={CONV} account={accountWith(XHIGH)} live={liveWith('opus')} provider="grok" />);
    const trigger = screen.getByTestId('session-model');
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(trigger);
    });
    await screen.findByTestId('effort-control');
    expect(screen.queryByRole('switch', { name: 'Ultracode' })).toBeNull();
  });
});
